package server

import (
	"sort"
	"strings"
	"unicode"
)

type handoffEvidence struct {
	terms map[string]bool
	files []string
	used  map[string]bool
}

var handoffCommonWords = strings.Fields("about after again also and are been before both can could does doing done each file files for from have here into just made make more most need only other our out please same should some than that the their them then there these they this those through use used using want was were what when where which while will with work would you your user assistant session project")

func handoffWords(value string) map[string]bool {
	words := map[string]bool{}
	for _, word := range strings.FieldsFunc(strings.ToLower(value), func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsNumber(c) }) {
		if len([]rune(word)) >= 3 && !includes(handoffCommonWords, word) {
			words[word] = true
		}
	}
	return words
}

func addHandoffEvidence(evidence map[string]*handoffEvidence, resource Object, conversation string, files []string) {
	sourceID := text(resource["sourceId"])
	item := evidence[sourceID]
	if item == nil {
		item = &handoffEvidence{terms: map[string]bool{}, used: map[string]bool{}}
		evidence[sourceID] = item
	}
	for word := range handoffWords(text(resource["title"]) + "\n" + conversation + "\n" + strings.Join(files, "\n")) {
		item.terms[word] = true
	}
	item.files = append(item.files, files...)
	for _, id := range stringsOf(resource["contextSources"]) {
		item.used[id] = true
	}
}

func handoffOverlap(query map[string]bool, value string) int {
	count := 0
	for word := range handoffWords(value) {
		if query[word] {
			count++
		}
	}
	return count
}

func handoffRelevance(query map[string]bool, title, content string) int {
	titleMatches := handoffOverlap(query, title)
	best := 0
	for paragraph := range strings.SplitSeq(content, "\n\n") {
		best = max(best, handoffOverlap(query, paragraph))
	}
	minimum := min(2, len(query))
	if minimum == 0 || max(titleMatches, best) < minimum {
		return 0
	}
	return titleMatches*2 + best*3
}

func handoffScopeMatches(evidence *handoffEvidence, scope string) bool {
	if scope == "" {
		return true
	}
	for _, file := range evidence.files {
		if file == scope || strings.HasPrefix(file, scope+"/") {
			return true
		}
	}
	return false
}

// Suggestions are a read-only list of accepted, accessible context from the
// source repositories of the reviewed sessions. A subsequent handoff includes
// only the explicit IDs, so deselection can never be undone by ranking again.
func (r Reader) handoffSuggestions(q *Queries, project string, kinds []string, evidence map[string]*handoffEvidence, selected []string, limit int) []Object {
	suggestions := []Object{}
	if len(evidence) == 0 || limit <= 0 {
		return suggestions
	}
	sourceIDs := []string{}
	for id := range evidence {
		sourceIDs = append(sourceIDs, id)
	}
	held, superseded := map[string]bool{}, map[string]bool{}
	for _, id := range r.Store.heldMemoryIDs(q, r.User, project) {
		held[id] = true
	}
	rows := q.Rows(`select payload from orka.resources where project_id=$1 and payload->>'deleted'='false'
		and coalesce(payload->>'sourceId','')=any($2::text[]) and payload->>'kind' in ('memory','skill')
		order by revision desc,id`, project, sourceIDs)
	visible := []Object{}
	for _, row := range rows {
		resource := object(row["payload"])
		id, kind := text(resource["resourceId"]), policyClass(resource)
		if !includes([]string{"memory", "skill"}, kind) || (kinds != nil && !includes(kinds, kind)) || held[id] || !r.Store.canRead(q, r.User, project, id) {
			continue
		}
		visible = append(visible, resource)
		for _, old := range stringsOf(field(resource["memory"], "supersedes")) {
			superseded[old] = true
		}
	}
	type ranked struct {
		item  Object
		score int
	}
	ranking := []ranked{}
	for _, resource := range visible {
		id, kind := text(resource["resourceId"]), policyClass(resource)
		if includes(selected, id) || superseded[id] {
			continue
		}
		source := evidence[text(resource["sourceId"])]
		if source == nil || !handoffScopeMatches(source, text(field(resource["memory"], "scope"))) {
			continue
		}
		path := "content.md"
		if kind == "skill" {
			path = "SKILL.md"
		}
		// Oversized or missing content is unavailable for preview, but
		// must not prevent a handoff of the selected sessions.
		content := ""
		available := false
		for _, file := range array(resource["files"]) {
			if field(file, "path") != path || number(field(file, "size")) > 1_000_000 {
				continue
			}
			raw, err := r.Store.Blobs.Read(project, text(field(file, "hash")))
			if err != nil || int64(len(raw)) != number(field(file, "size")) {
				break
			}
			content, err = decodeText(raw)
			available = err == nil
			break
		}
		if !available {
			continue
		}
		score := handoffRelevance(source.terms, text(resource["title"]), content)
		if source.used[id] {
			score += 1000
		}
		if score > 0 {
			ranking = append(ranking, ranked{r.source(resource), score})
		}
	}
	sort.SliceStable(ranking, func(i, j int) bool { return ranking[i].score > ranking[j].score })
	counts := map[string]int{}
	for _, candidate := range ranking {
		kind := text(candidate.item["kind"])
		if counts[kind] >= 4 || len(suggestions) >= limit {
			continue
		}
		counts[kind]++
		suggestions = append(suggestions, candidate.item)
	}
	return suggestions
}

// A selected resource can become held through its provenance, or a memory
// can be superseded, without changing its own revision.
func (r Reader) reviewedHandoffResource(q *Queries, project string, resource Object) bool {
	id := text(resource["resourceId"])
	held := r.Store.heldMemoryIDs(q, r.User, project)
	if includes(held, id) {
		return false
	}
	rows := q.Rows(`select payload from orka.resources where project_id=$1 and payload->>'deleted'='false'
        and payload->>'kind'='memory' and payload->'memory'->'supersedes' ? $2`, project, id)
	for _, row := range rows {
		successor := object(row["payload"])
		if successorID := text(successor["resourceId"]); !includes(held, successorID) && r.Store.canRead(q, r.User, project, successorID) {
			return false
		}
	}
	return true
}
