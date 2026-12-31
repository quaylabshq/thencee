package server

import (
	"net/http"
	"slices"
	"testing"
)

func TestStalePlanSync(t *testing.T) {
	const push = "/v2/sync/push?intake=1"
	for _, mode := range []string{"cloud", "self-hosted"} {
		t.Run(mode, func(t *testing.T) {
			f := newCLIFixture(t, mode)
			laptop := f.desktop(f.alice, "Laptop")
			desktop := f.desktop(f.alice, "Desktop")
			id := newID()
			change := func(device string, revision int64, title, body string) Object {
				input := cliChange(f.project, device, cliResource("plan", id, f.upload(f.alice, f.project, "content.md", body, 200)))
				input["baseRevision"] = revision
				object(input["resource"])["title"] = title
				return input
			}
			post := func(path string, input Object, status int) Object {
				return f.call(http.MethodPost, path, f.alice, input, status)
			}
			base := eventRevision(post(push, change(laptop, 0, "Plan", "a\nb\nc\n"), 200))
			incoming := change(laptop, base, "Plan", "a\nB\nc\n")
			post(queuePush, incoming, http.StatusAccepted)
			current := eventRevision(post(push, change(desktop, base, "Shared plan", "A\nb\nc\n"), 200))
			f.processQueuedIntake(true)
			response := post(queuePush, incoming, 200)
			expectSummary(t, "independent edits", response, intakeMerged, nil)
			accepted := post(push, incoming, 200)
			merged := object(field(accepted["event"], "resource"))
			if eventRevision(accepted) != current+1 || merged["title"] != "Shared plan" || fileMap(merged)["content.md"]["hash"] != bytesHash([]byte("A\nB\nc\n")) {
				t.Fatalf("independent edits lost: %v", merged)
			}
			if replay := post(push, incoming, 200); Canonical(replay) != Canonical(accepted) {
				t.Fatal("replay changed the publication")
			}

			overlap := change(laptop, base, "Plan", "other\nb\nc\n")
			for _, path := range []string{"/v2/sync/push", push, "/v2/sharing/selected"} {
				input := merge(overlap, Object{"id": newID()})
				refusal := post(path, input, http.StatusConflict)
				if refusal["code"] != "resource_merge_conflict" || !slices.Equal(stringsOf(refusal["paths"]), []string{"content.md"}) {
					t.Fatalf("%s did not identify the conflicting file: %v", path, refusal)
				}
				if again := post(path, input, http.StatusConflict); Canonical(again) != Canonical(refusal) {
					t.Fatalf("refusal replay changed: %v", again)
				}
			}
			changedTitle := change(laptop, base, "Local plan", "a\nb\nc\n")
			if title := post(push, changedTitle, http.StatusConflict); title["code"] != resourceMergeConflict {
				t.Fatalf("overlapping title edit was not held: %v", title)
			}
			post(queuePush, overlap, http.StatusAccepted)
			f.processQueuedIntake(true)
			rejected := post(queuePush, overlap, 200)
			expectSummary(t, "queued overlap", rejected, intakeRejected, "resource_merge_conflict")
			if retry := post(queuePush, overlap, 200); Canonical(retry) != Canonical(rejected) {
				t.Fatal("retry changed the rejection")
			}
			if row := f.row("select revision, payload from orka.resources where project_id=$1 and id=$2", f.project, id); number(row["revision"]) != current+1 ||
				fileMap(object(row["payload"]))["content.md"]["hash"] != fileMap(merged)["content.md"]["hash"] {
				t.Fatal("a stale change replaced the accepted plan")
			}
			if f.count("select count(*) from orka.events where project_id=$1", f.project) != 3 {
				t.Fatal("a refusal appended an event")
			}
			if f.count("select count(*) from orka.receipts where project_id=$1", f.project) != 3 {
				t.Fatal("a refusal acknowledged a publication")
			}
			resolved := change(laptop, current+1, "Shared plan", "merged by author\nB\nc\n")
			if eventRevision(post(push, resolved, 200)) != current+2 {
				t.Fatal("reviewed update did not commit exactly once")
			}
		})
	}
}

func TestMergeTextForPublication(t *testing.T) {
	for _, tc := range []struct {
		name, base, a, b, want string
		ok                     bool
	}{
		{"independent", "a\nb\nc\n", "A\nb\nc\n", "a\nb\nC\n", "A\nb\nC\n", true},
		{"shared hunk", "a\nb\nc\n", "A\nB\nc\n", "a\nB\nC\n", "A\nB\nC\n", true},
		{"same insertion", "a\nb\n", "A\nx\nb\n", "a\nx\nb\n", "A\nx\nb\n", true},
		{"both delete", "a\nb\nc\n", "a\nc\n", "a\n", "a\n", true},
		{"line endings", "\ufeffa\r\nb\r\nc", "\ufeffA\r\nb\r\nc", "\ufeffa\r\nb\r\nC", "\ufeffA\r\nb\r\nC", true},
		{"different replacements", "a\nb\nc\n", "A\nb\nc\n", "other\nb\nC\n", "", false},
		{"delete versus edit", "a\nb\nc\n", "a\nc\n", "a\nB\nc\n", "", false},
		{"different insertions", "a\nb\n", "a\nx\nb\n", "a\ny\nb\n", "", false},
		{"append without newline", "a\n", "a", "a\nb\n", "", false},
		{"empty base", "", "x", "y", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, versions := range [][2]string{{tc.a, tc.b}, {tc.b, tc.a}} {
				if got, ok := mergeText(tc.base, versions[0], versions[1], true); got != tc.want || ok != tc.ok {
					t.Fatalf("merge returned %q, %t; want %q, %t", got, ok, tc.want, tc.ok)
				}
			}
		})
	}
}

func TestResourceMergeConflictingPaths(t *testing.T) {
	project := newID()
	store := &Store{Blobs: &Blobs{Root: t.TempDir()}}
	file := func(path, body string) Object {
		hash, err := store.Blobs.Put(project, []byte(body))
		if err != nil {
			t.Fatal(err)
		}
		return Object{"path": path, "hash": hash, "size": len(body), "executable": false}
	}
	manifest := func(files ...Object) Object { return Object{"files": values(files)} }
	base := manifest(file("a", "a\nb\n"), file("b", "1"), file("d", "1"), file("e", "1"), file("f", "1"))
	current := manifest(file("a", "A\nb\n"), file("b", "2"), file("c", "1"),
		file("d", "2\x00"), file("e", "2"), file("f", "\xff"))
	incoming := manifest(file("a", "a\nB\n"), file("c", "2"), file("d", "3"),
		merge(file("e", "1"), Object{"executable": true}), file("f", "3"))
	for _, versions := range [][2]Object{{current, incoming}, {incoming, current}} {
		q := &Queries{}
		got := store.mergeFiles(q, project, base, versions[0], versions[1])
		conflict, ok := q.err.(*HTTPError)
		if got != nil || !ok || conflict.Code != resourceMergeConflict || conflict.Status != http.StatusConflict ||
			!slices.Equal(stringsOf(conflict.Detail["paths"]), []string{"b", "c", "d", "e", "f"}) {
			t.Fatalf("wanted all conflicting paths and no partial result, got %v, %#v", got, q.err)
		}
		if _, err := store.Blobs.Read(project, bytesHash([]byte("A\nB\n"))); err == nil {
			t.Fatal("wrote a partial merge before all paths were checked")
		}
	}
}

func TestResourceMergeAgreedAndOneSidedChanges(t *testing.T) {
	file := func(path, hash string) Object { return Object{"path": path, "hash": hash} }
	manifest := func(files ...Object) Object { return Object{"files": values(files)} }
	base := manifest(file("a", "1"), file("b", "1"), file("c", "1"), file("d", "1"))
	current := manifest(file("b", "1"), file("c", "2"), file("d", "1"), file("e", "1"))
	incoming := manifest(file("a", "1"), file("c", "2"), file("d", "2"), file("f", "1"))
	want := manifest(file("c", "2"), file("d", "2"), file("e", "1"), file("f", "1"))
	for _, versions := range [][2]Object{{current, incoming}, {incoming, current}} {
		q := &Queries{}
		if got := (&Store{}).mergeFiles(q, "", base, versions[0], versions[1]); q.err != nil || Canonical(got) != Canonical(want["files"]) {
			t.Fatalf("merge returned %v, %v; want %v", got, q.err, want)
		}
	}
}
