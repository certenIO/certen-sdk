// Writes test/fixtures/entries/vectors.json with the reader and the writer of certenIO/certen-proofs-service (pkg/outcome/entry): put it there as
// zz_dump_test.go, for one run, and call: VECTORS_OUT=<file> go test ./pkg/outcome/entry/ -run TestDumpVectors -count=1
// Made on 2026-12-24 from ae26cb8 plus the ruling of a person (replacedBlock.found equal to hash), which was not committed there yet.
package entry

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestDumpVectors(t *testing.T) {
	must := func(c Correction) Correction {
		b, err := c.encode()
		if err != nil {
			t.Fatal(err)
		}
		r, err := ReadCorrection(b)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	first, err := Read([]byte(golden))
	if err != nil {
		t.Fatal(err)
	}
	one, _ := ReadCorrection([]byte(goldenCorrection))
	next := corrected()
	next.State.Evidence, next.State.BlockHash = h("9"), h("a")
	next.Corrects, next.Was, next.Gone, next.Found = one.Hash, one.State, h("6"), h("b")
	two := must(next)
	x := next
	x.Was = ran()
	x.Number = 5
	liar := must(x)
	x = next
	x.Corrects = first.Hash
	unnamed := must(x)
	x = next
	x.Was.Block++
	twisted := must(x)
	x = corrected()
	x.State.Evidence = h("c")
	rival := must(x)
	x = corrected()
	x.State.Evidence, x.Corrects, x.Was = h("d"), rival.Hash, rival.State
	after := must(x)
	back := must(Correction{Said: Said{Key: key, Index: 2, State: ran()}, Corrects: one.Hash, Was: one.State, Number: 6, Gone: h("6"), Found: h("2")})
	x = corrected()
	x.Corrects, x.Was = back.Hash, back.State
	again := must(x)
	x = corrected()
	x.Key.ChainID++
	elsewhere := must(x)
	x = corrected()
	x.Index++
	otherLeg := must(x)
	x = corrected()
	x.Found = x.Gone
	ruled := must(x)
	size := corrected()
	size.Was.Size++
	resized := must(size)

	named := map[string]string{"first": golden}
	hashes := map[string]string{"first": first.Hash}
	list := map[string]Correction{"one": one, "two": two, "liar": liar, "unnamed": unnamed, "twisted": twisted, "rival": rival, "after": after, "back": back, "again": again, "elsewhere": elsewhere, "otherLeg": otherLeg, "ruled": ruled, "resized": resized}
	for n, c := range list {
		named[n], hashes[n] = string(c.Bytes), c.Hash
	}
	type cs struct {
		Name  string   `json:"name"`
		List  []string `json:"list"`
		Holds string   `json:"holds"`
		Chain int      `json:"chain"`
	}
	var cases []cs
	long := []string{"one"}
	at := one
	for i := 0; i < 24; i++ { // no upper limit: the outcome goes and comes back
		c := corrected()
		if i%2 == 0 {
			c = Correction{Said: Said{Key: key, Index: 2, State: ran()}, Number: 6, Gone: h("6"), Found: h("2")}
		}
		c.Corrects, c.Was = at.Hash, at.State
		at = must(c)
		n := "long" + string(rune('a'+i))
		list[n], named[n], hashes[n] = at, string(at.Bytes), at.Hash
		long = append(long, n)
	}
	for _, c := range []struct {
		name string
		list []string
	}{
		{"none", nil}, {"one", []string{"one"}}, {"two", []string{"one", "two"}}, {"a copy", []string{"one", "two", "one"}}, {"the second alone", []string{"two"}},
		{"the second before the first", []string{"two", "one"}}, {"one that says another thing of it", []string{"one", "liar"}}, {"one that names another entry", []string{"one", "unnamed"}},
		{"one with another block of it", []string{"one", "twisted"}}, {"one with another size of it", []string{"resized"}}, {"two of one entry", []string{"one", "rival"}}, {"in the other order", []string{"rival", "one"}},
		{"what follows the second of them", []string{"one", "rival", "after"}}, {"and what follows the first", []string{"one", "rival", "after", "two"}},
		{"an outcome that comes back", []string{"one", "back"}}, {"and goes again", []string{"one", "back", "again"}}, {"one of another chain", []string{"elsewhere"}}, {"one of another leg", []string{"otherLeg"}},
		{"a person ruled", []string{"ruled"}}, {"no upper limit", long},
	} {
		var l []Correction
		for _, n := range c.list {
			l = append(l, list[n])
		}
		cases = append(cases, cs{c.name, append([]string{}, c.list...), Newest(first, l).Hash, len(Chain(first, l))})
	}
	type bad struct {
		Name  string `json:"name"`
		Bytes string `json:"bytes"`
		Other bool   `json:"other"`
	}
	var refused []bad
	add := func(name, s string, read func([]byte) error) {
		err := read([]byte(s))
		if err == nil {
			t.Fatal(name)
		}
		refused = append(refused, bad{name, s, errors.Is(err, ErrOther)})
	}
	rc := func(b []byte) error { _, err := ReadCorrection(b); return err }
	re := func(b []byte) error { _, err := Read(b); return err }
	for _, x := range [][3]string{
		{"a space", `{"core":`, `{ "core":`}, {"another key", `"outcomeProof":null`, `"outcomeProof":null,"x":1`}, {"no entry before", `"corrects":"0x`, `"corrects":"`},
		{"the same block, and it did not decide", `"replacedBlock":{"found":"` + h("8") + `","hash":"` + h("2"), `"replacedBlock":{"found":"` + h("9") + `","hash":"` + h("9")},
		{"a ruling with another number", `"replacedBlock":{"found":"` + h("8") + `","hash":"` + h("2") + `","number":"5"`, `"replacedBlock":{"found":"` + h("2") + `","hash":"` + h("2") + `","number":"6"`},
		{"a block number with a zero", `"number":"5"},"was"`, `"number":"05"},"was"`}, {"the same evidence", h("7")[2:], h("5")[2:]},
		{"was says two things", `"reason":null`, `"reason":"window_passed"`}, {"was has another key", `"was":{`, `"was":{"a":1,`}, {"another module", `"module":"evm"`, `"module":"mn"`},
	} {
		s := strings.ReplaceAll(goldenCorrection, x[1], x[2])
		if s == goldenCorrection {
			t.Fatal(x[0])
		}
		add("correction: "+x[0], s, rc)
	}
	for _, x := range [][3]string{
		{"an end", `"signatures":[]}`, `"signatures":[]} `}, {"a signature", `"signatures":[]`, `"signatures":["x"]`}, {"a key twice", `"kind":1`, `"kind":1,"kind":1`},
		{"an outcome proof", `"outcomeProof":null`, `"outcomeProof":"x"`}, {"chain with a zero", `"chainId":"84532"`, `"chainId":"084532"`}, {"chain 0", `"chainId":"84532"`, `"chainId":"0"`},
		{"chain above 64 bits", `"chainId":"84532"`, `"chainId":"18446744073709551616"`}, {"kernel in capitals", `0xabab`, `0xABab`}, {"kind 3", `"kind":1`, `"kind":3`}, {"leg 16", `"legIndex":2`, `"legIndex":16`},
		{"another place", `"location":"zkev/1/55`, `"location":"zkev/1/65`}, {"size 0", `"size":"7"`, `"size":"0"`}, {"a reason and a run", `"reason":null`, `"reason":"window_passed"`},
		{"no run, but executed", `"transaction":"` + h("3") + `"`, `"transaction":null`}, {"not executed, but a run", `"status":"executed"`, `"status":"not_executed"`},
		{"met without declaration", `"no_effect_declared"`, `"met"`}, {"verdict of no run", `"no_effect_declared"`, `"not_executed"`}, {"unmet of none", `"which":[]`, `"which":[1]`},
		{"a why", `"why":null`, `"why":"wrapped_execution"`}, {"a declaration", `"declaration":null`, `"declaration":"` + h("6") + `"`}, {"another module", `"module":"evm"`, `"module":"mn"`},
	} {
		s := strings.Replace(golden, x[1], x[2], 1)
		if s == golden {
			t.Fatal(x[0])
		}
		add("entry: "+x[0], s, re)
	}
	read := []string{}
	d := `"declaration":"` + h("6") + `"`
	for _, x := range []string{d + `,"verdict":"met","which":[],"why":null`, d + `,"verdict":"only_slots_declared","which":[],"why":null`, d + `,"verdict":"unmet","which":[0,3],"why":null`,
		d + `,"verdict":"unprovable","which":[],"why":"wrapped_execution"`, `"declaration":null,"verdict":"unprovable","which":[],"why":"invalid_declaration"`} {
		s := strings.Replace(golden, `"declaration":null,"verdict":"no_effect_declared","which":[],"why":null`, x, 1)
		if err := re([]byte(s)); err != nil {
			t.Fatal(err)
		}
		read = append(read, s)
	}
	for _, x := range []string{d + `,"verdict":"unmet","which":[],"why":null`, d + `,"verdict":"unmet","which":[3,0],"why":null`, d + `,"verdict":"unmet","which":[3,3],"why":null`, d + `,"verdict":"unprovable","which":[],"why":null`,
		d + `,"verdict":"unprovable","which":[],"why":"other"`, d + `,"verdict":"unprovable","which":[],"why":"invalid_declaration"`, `"declaration":null,"verdict":"unprovable","which":[],"why":"wrapped_execution"`} {
		add("entry: effects "+x, strings.Replace(golden, `"declaration":null,"verdict":"no_effect_declared","which":[],"why":null`, x, 1), re)
	}
	out, err := json.MarshalIndent(map[string]any{"entries": named, "hashes": hashes, "cases": cases, "refused": refused, "read": read}, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("VECTORS_OUT"), append(out, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
}
