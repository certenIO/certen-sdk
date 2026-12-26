// Vectors of the objects that KourouPatch1 and 2 extend, as Accumulate itself writes them.
package main

import (
	"encoding/hex"
	"encoding/json"
	"math/big"
	"os"
	"time"

	"gitlab.com/accumulatenetwork/accumulate/pkg/types/network"
	"gitlab.com/accumulatenetwork/accumulate/pkg/url"
	. "gitlab.com/accumulatenetwork/accumulate/protocol"
)

type vector struct {
	Name  string `json:"name"`
	Class string `json:"class"`
	Union string `json:"union,omitempty"`
	Hex   string `json:"hex"`
	JSON  any    `json:"json"`
}

var out []vector

func add(name, class, union string, v interface{ MarshalBinary() ([]byte, error) }) {
	b, err := v.MarshalBinary()
	if err != nil {
		panic(err)
	}
	j, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	out = append(out, vector{name, class, union, hex.EncodeToString(b), json.RawMessage(j)})
}

func h(b byte) (x [32]byte) {
	for i := range x {
		x[i] = b
	}
	return
}

func main() {
	page := url.MustParse("acc://vr-t249.acme/book/1")
	id := url.MustParse("acc://vr-t249.acme/data").WithTxID(h(7))
	vote := func(d *AuthorityDecision) *AuthoritySignature {
		return &AuthoritySignature{Origin: page, Authority: url.MustParse("acc://vr-t249.acme/book"), Vote: VoteTypeAccept, TxID: id, Cause: page.WithTxID(h(8)), Delegator: []*url.URL{page}, Memo: "m", Decision: d}
	}
	add("a vote of before the patch", "AuthoritySignature", "Signature", vote(nil))
	add("a vote with what decided it", "AuthoritySignature", "Signature", vote(&AuthorityDecision{SignerVersion: 3, KeyCount: 4, AcceptThreshold: 2, RejectThreshold: 1, ResponseThreshold: 2, Signatures: [][32]byte{h(1), h(2)}}))
	add("a vote with the least that decides", "AuthoritySignature", "Signature", vote(&AuthorityDecision{SignerVersion: 1, KeyCount: 1, AcceptThreshold: 1, Signatures: [][32]byte{h(1)}}))
	add("a vote with an empty decision", "AuthoritySignature", "Signature", vote(&AuthorityDecision{}))

	ledger := func(a ...*ExecutorActivation) *SystemLedger {
		return &SystemLedger{Url: url.MustParse("acc://bvn-BVN1.acme/ledger"), Index: 300, Timestamp: time.Unix(1700000000, 0).UTC(), AcmeBurnt: *big.NewInt(5), ExecutorVersion: ExecutorVersionV2Kourou, Activations: a}
	}
	add("a ledger of before the patch", "SystemLedger", "Account", ledger())
	add("a ledger with one activation", "SystemLedger", "Account", ledger(&ExecutorActivation{Version: ExecutorVersionV2Kourou, KourouPatch: 2, BlockIndex: 200}))
	add("a ledger with two", "SystemLedger", "Account", ledger(&ExecutorActivation{Version: ExecutorVersionV2Kourou, KourouPatch: 1, BlockIndex: 200}, &ExecutorActivation{Version: ExecutorVersionVNext, KourouPatch: 1, BlockIndex: 250}))

	pa := PartitionAnchor{Source: url.MustParse("acc://bvn-BVN1.acme"), MajorBlockIndex: 1, MinorBlockIndex: 20, RootChainIndex: 30, RootChainAnchor: h(3), StateTreeAnchor: h(4)}
	with := pa
	with.ExecutorVersion = ExecutorVersionV2Kourou
	for _, x := range []struct {
		n string
		a PartitionAnchor
	}{{" of before the patch", pa}, {" with the version", with}} {
		add("a partition's anchor"+x.n, "BlockValidatorAnchor", "TransactionBody", &BlockValidatorAnchor{PartitionAnchor: x.a, AcmeBurnt: *big.NewInt(9)})
		inner := x.a
		add("the directory's anchor"+x.n, "DirectoryAnchor", "TransactionBody", &DirectoryAnchor{PartitionAnchor: x.a, MakeMajorBlock: 2, MakeMajorBlockTime: time.Unix(1700000000, 0).UTC(), Receipts: []*PartitionAnchorReceipt{{Anchor: &inner}}})
	}
	add("an anchors account", "AnchorLedger", "Account", &AnchorLedger{Url: url.MustParse("acc://dn.acme/anchors"), MinorBlockSequenceNumber: 4, Sequence: []*PartitionSyntheticLedger{{Url: url.MustParse("acc://bvn-BVN1.acme"), Produced: 1, Received: 2, Delivered: 2, LastBlockIndex: 777}}})
	t := time.Unix(1700000000, 0).UTC()
	add("an entry of the root index of before the patch", "IndexEntry", "", &IndexEntry{Source: 900, BlockIndex: 300, BlockTime: &t})
	add("an entry of the root index with the version", "IndexEntry", "", &IndexEntry{Source: 900, BlockIndex: 300, BlockTime: &t, ExecutorVersion: ExecutorVersionV2Kourou})
	for level, n := range []string{"globals of before the patch", "globals at level 1", "globals at level 2"} {
		g := network.NewGlobals(nil)
		g.Globals.KourouPatch = uint64(level)
		add(n, "NetworkGlobals", "", g.Globals)
	}
	e := json.NewEncoder(os.Stdout)
	e.SetIndent("", " ")
	if err := e.Encode(map[string]any{"format": "kourou-patches/1", "source": "Accumulate main 521343ff3 with !1347 (8616e1227)", "vectors": out}); err != nil {
		panic(err)
	}
}
