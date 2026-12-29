package server

import (
	"strings"
	"testing"
)

func TestHandoffContextRelevance(t *testing.T) {
	query := handoffWords("The offline replication queue needs an idempotent retry.")
	if handoffRelevance(query, "Offline replication", "Queue retries are idempotent.") == 0 {
		t.Fatal("related memory was not selected")
	}
	if handoffRelevance(query, "Unrelated", "The illustrations use colored pencils.") != 0 {
		t.Fatal("unrelated memory was selected")
	}
	evidence := &handoffEvidence{files: []string{"src/sync/queue.go"}}
	if !handoffScopeMatches(evidence, "src/sync") || handoffScopeMatches(evidence, "src/settings") {
		t.Fatal("folder relevance did not follow session evidence")
	}
}

func TestSharedHandoffContextReview(t *testing.T) {
	f := newTeamSessionFixture(t)
	source, other := newID(), newID()
	if _, err := f.store.Pool.Exec(t.Context(), "insert into orka.project_sources(project_id,id,name) values($1,$2,'Source'),($1,$3,'Other')", f.project, source, other); err != nil {
		t.Fatal(err)
	}
	seed := func(id, src, kind, title, path string, content []byte, revision int64) {
		t.Helper()
		hash, err := f.store.Blobs.Put(f.project, content)
		if err != nil {
			t.Fatal(err)
		}
		resource := Object{"resourceId": id, "projectId": f.project, "sourceId": src, "kind": kind, "title": title,
			"owner": f.owner, "updatedBy": f.owner, "updatedAt": stamp(), "source": "shared", "deleted": false,
			"revision": revision, "logicalPath": "knowledge/" + id, "files": []Object{{"path": path, "hash": hash, "size": len(content), "executable": false}}}
		if kind == "session" {
			resource["source"], resource["sessionFormat"] = "codex", cloudTranscriptFormat
		}
		if _, err := f.store.Pool.Exec(t.Context(), "insert into orka.resources values($1,$2,$3,$4)", f.project, id, revision, resource); err != nil {
			t.Fatal(err)
		}
	}
	session, memory, skill, unrelated, foreign := newID(), newID(), newID(), newID(), newID()
	seed(session, source, "session", "Offline replication queue", teamSessionFilePath, teamSessionTestBytes(t,
		`{"format":"orka-transcript-v1","provider":"codex","turns":[{"role":"user","text":"Fix offline replication queue retry."}]}`), 1)
	seed(memory, source, "memory", "Offline replication", "content.md", []byte("Retry preserves the idempotent queue."), 2)
	seed(skill, source, "skill", "Replication queue", "SKILL.md", []byte("Review offline replication failures."), 3)
	seed(unrelated, source, "memory", "Typography", "content.md", []byte("Choose colored pencils."), 4)
	seed(foreign, other, "memory", "Offline replication", "content.md", []byte("Offline replication queue retry."), 5)

	reader := Reader{f.store, f.owner, "https://example.test"}
	base := Object{"projectId": f.project, "goal": "Continue the selected session", "sessionIds": []string{session}}
	call := func(args Object, kinds []string) (Object, error) {
		t.Helper()
		result, err := reader.scoped(t.Context(), f.project, func(q *Queries) any {
			return reader.handoff(q, f.project, merge(base, args), kinds, false)
		})
		return object(result), err
	}
	preview, err := call(Object{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, candidate := range array(preview["contextSuggestions"]) {
		ids = append(ids, text(field(candidate, "id")))
	}
	if len(ids) != 2 || !includes(ids, memory) || !includes(ids, skill) {
		t.Fatalf("preview returned incorrect context: %v", ids)
	}
	if len(array(preview["sources"])) != 1 || strings.Contains(text(preview["markdown"]), "idempotent queue") {
		t.Fatal("preview added unreviewed sources")
	}
	empty, err := call(Object{"resourceIds": []string{}}, nil)
	if err != nil || empty["contextSuggestions"] != nil || len(array(empty["sources"])) != 1 {
		t.Fatalf("explicit deselection returned extra context: %v %v", empty, err)
	}
	limited, err := call(Object{"suggestContext": true}, []string{"session", "memory"})
	if err != nil || len(array(limited["contextSuggestions"])) != 1 || field(array(limited["contextSuggestions"])[0], "id") != memory {
		t.Fatalf("preview ignored grant: %v %v", limited, err)
	}
	revisions := []Object{{"id": session, "revision": 1}, {"id": skill, "revision": 3}}
	final, err := call(Object{"resourceIds": []string{skill}, "expectedRevisions": revisions}, nil)
	if err != nil || len(array(final["sources"])) != 2 || !strings.Contains(text(final["markdown"]), "Review offline replication failures.") || strings.Contains(text(final["markdown"]), "idempotent queue") {
		t.Fatalf("reviewed skill and deselected memory were not respected: %v %v", final, err)
	}
	if _, err := call(Object{"resourceIds": []string{skill}, "expectedRevisions": []Object{{"id": session, "revision": 1}, {"id": skill, "revision": 2}}}, nil); err == nil {
		t.Fatal("changed skill revision was accepted")
	}
	hold := newID()
	if _, err := f.store.Pool.Exec(t.Context(), `update orka.resources set payload=jsonb_set(payload,'{contextSources}',jsonb_build_array($3::text)) where project_id=$1 and id=$2`, f.project, skill, unrelated); err != nil {
		t.Fatal(err)
	}
	request := Object{"id": hold, "author": f.owner, "resourceId": unrelated, "type": "change", "decisionKind": memoryConflict, "status": "held"}
	if _, err := f.store.Pool.Exec(t.Context(), `insert into orka.review_requests values($1,$2,$3,'hash',$4,'{}')`, f.project, hold, f.owner, request); err != nil {
		t.Fatal(err)
	}
	if _, err := call(Object{"resourceIds": []string{skill}, "expectedRevisions": revisions}, nil); err == nil {
		t.Fatal("skill derived from held memory passed reviewed selection")
	}
	successor := newID()
	seed(successor, source, "memory", "Offline replication successor", "content.md", []byte("New decision"), 6)
	if _, err := f.store.Pool.Exec(t.Context(), `update orka.resources set payload=jsonb_set(payload,'{memory}',jsonb_build_object('supersedes',jsonb_build_array($3::text))) where project_id=$1 and id=$2`, f.project, successor, memory); err != nil {
		t.Fatal(err)
	}
	if _, err := call(Object{"resourceIds": []string{memory}, "expectedRevisions": []Object{{"id": session, "revision": 1}, {"id": memory, "revision": 2}}}, nil); err == nil {
		t.Fatal("superseded memory passed reviewed selection")
	}
	legacy, err := call(Object{"resourceIds": []string{memory}}, nil)
	if err != nil || len(array(legacy["sources"])) != 2 || !strings.Contains(text(legacy["markdown"]), "idempotent queue") {
		t.Fatalf("legacy explicit resources were not respected: %v %v", legacy, err)
	}
}
