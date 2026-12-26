// Lengths of data account states as Accumulate itself writes them (rule I-4 of the light client refuses exactly 64 bytes).
package main

import (
	"encoding/json"
	"os"
	"strings"

	"gitlab.com/accumulatenetwork/accumulate/pkg/url"
	. "gitlab.com/accumulatenetwork/accumulate/protocol"
)

type auth struct {
	URL      string `json:"url"`
	Disabled bool   `json:"disabled,omitempty"`
}
type vec struct {
	URL         string `json:"url"`
	Authorities []auth `json:"authorities"`
	Length      int    `json:"length"`
}

func main() {
	var out []vec
	add := func(u string, as ...auth) {
		d := &DataAccount{Url: url.MustParse(u)}
		for _, a := range as {
			d.Authorities = append(d.Authorities, AuthorityEntry{Url: url.MustParse(a.URL), Disabled: a.Disabled})
		}
		b, err := d.MarshalBinary()
		if err != nil {
			panic(err)
		}
		if as == nil {
			as = []auth{}
		}
		out = append(out, vec{u, as, len(b)})
	}
	for n := 1; n <= 24; n++ { // around 64 with one authority
		adi := "acc://" + strings.Repeat("a", n) + ".acme"
		add(adi+"/data", auth{URL: adi + "/book"})
	}
	adi := "acc://abcd.acme"
	add(adi+"/kernel", auth{URL: adi + "/book"}, auth{URL: "acc://x.acme/b"})
	add(adi+"/kernel", auth{URL: adi + "/book", Disabled: true})
	add(adi+"/kernel", auth{URL: adi + "/book", Disabled: true}, auth{URL: "acc://x.acme/b"})
	add(adi + "/kernel")
	add("acc://" + strings.Repeat("b", 40) + ".acme/x")
	long := strings.Repeat("c", 63)
	add("acc://"+long+".acme/"+strings.Repeat("k", 60), auth{URL: "acc://" + long + ".acme/book"}) // over 127 bytes: longer length prefixes
	add("acc://"+long+".acme/kernel", auth{URL: "acc://" + long + ".acme/" + strings.Repeat("k", 60)}, auth{URL: "acc://x.acme/b"})
	json.NewEncoder(os.Stdout).Encode(map[string]any{"format": "kernel-state-length/1", "source": "Accumulate main 521343ff3, DataAccount.MarshalBinary", "vectors": out})
}
