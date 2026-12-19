#!/usr/bin/env python3
"""Writes spec/refusals.json, spec/REFUSALS.md, spec/zkev1.schema.json and spec/release.schema.json from the tables below.

usage: python gen_spec_files.py <spec folder>/
"""
import json, sys

S = sys.argv[1]
R='''format|2.1, 2.2|not canonical JSON of the schema, or nodes or additions out of order
too_large|2.1|a limit is passed
addition_core|9|the addition names another core
addition_unknown|9|a kind of addition this version does not know
release_unknown|5|the id is not in the list, or the hash is not that release's
chain_not_in_release|5|no deployment on this chain
release_not_in_force|5|another release was in force at the deciding block
intent_encoding|7.1|the Accumulate transaction does not decode strictly
intent_mismatch|7.1|the transaction has another hash than the action key
index_invalid|7.1|item 0 is not a valid index, or the number of items is wrong
leg_mismatch|7.1|the leg at this place has another chain, kernel or kind, or does not exist
leaf_mismatch|6.1, 7.1|a payload is not the one the index names, or word 9 is not the entry hash
item_64_bytes|7.1|an executed leg's intent has an item of 64 bytes
kernel_url|7.2|an account URL is outside the kernel's grammar
kernel_build|7.2|the creation code is not a build of the release
kernel_address|7.2|the construction gives another address
kernel_source|6.1|the transaction is not on the account this kind of leg needs
kernel_code|7.2|other code at the kernel address, or none for an executed leg
header_rlp|3|not a block header
outcome_form|7.3, 7.4|fields that do not belong to this status or reason, or that are missing
parent_link|7.4|`parent` is not the parent of `block`
state_form|2.2|a trie node or an account value is malformed
replay_slot_unset|7.3|executed, but the kernel did not mark the transaction as used
replay_slot_set|7.4|not executed, but the kernel marked the transaction as used
event_block|7.3, 7.4|the deciding event is in another block
receipt|4|the transaction or receipt is not in the block, or it failed, or the log does not exist
node_unused|2.2|a trie node that no check needs
executed_log|7.3|the log is not this kernel's event for this transaction, or has another leaf
transaction_chain|7.3|the transaction was signed for another chain
window_rule|7.3|the block is outside the leg's window
adapter_not_in_release|5, 6.5|the adapter is not in the release
anchor_not_in_release|5|the anchor is not that adapter's in the release
light_client_not_in_release|5|the light client is not that anchor's in the release
adapter_not_in_kernel|7.3|the kernel does not trust this adapter at the deciding block
epoch_history|7.4|the list of CONTROLs does not end at the kernel's epoch
predecessor_form|7.4|the predecessor is not the one the leg names, or does not qualify
outcome_reason|7.4|the stated reason is not true at this block
control_log|7.4|the event is not the CONTROL that ended the leg's epoch
canonical_choice|6.5, 7.4|true, but another choice comes first by the rules
authorization_status|6.5|the anchors, the event or the verifier set say something else
authorization_form|6.5|fields that do not belong to this status, or that are missing
accumulate_receipt|6.5|the receipt does not lead to its anchor
anchor_code|7.2|other code at the anchor address
light_client_code|7.2|other code at the light client address
anchor_record|6.5|the anchor's record is missing or differs from the statement
intent_proven_log|6.5|not the anchor's first event for this transaction, or it differs from the statement
statement_id|6.1|not a P_intent statement
statement_version|6.1|an older version of P_intent
guest_version|6.1|word 1 is not 4
chain_id_hash|6.1, 6.4|a header of another partition
header_height|6.1|a height below the lowest allowed, or too wide
statement_chain|6.1|the statement is for another target chain
statement_anchor|6.1|the statement is for another anchor
statement_account|6.1|words 7 or 14 are not the source account
statement_tx|6.1|word 8 is not the transaction
statement_range|6.1|word 10 too wide, or word 13 not zero
executor_version|6.1|an Accumulate executor version that is not allowed
flags_unknown|6.1|an undefined flag bit
flags_required|6.1|a required flag is missing
public_values_length|6.4|a step statement of another length
public_values_mismatch_between_stacks|12|a pair of proof files with different public values
stack_missing|6.3|a proof of one stack is missing
program_id|6.3|not the program of the release
trailing_bytes|6.3|bytes after the proof
proof_length|6.3|the proof is too short
selector|6.3|another verifier version
exit_code|6.3|stack A: the program did not end well
vk_root|6.3|stack A: another recursion key
groth16_a|6.3|stack A does not verify
groth16_b|6.3|stack B does not verify
step_order|6.4|steps not ascending
step_chain_gap|6.4|a step starts at a header nobody has shown
step_statement|6.4|a step statement with a wrong value
step_unneeded|6.4|a step that leads to no named header
header_anchored|6.4|the light client has no header at this height
header_fork|6.4|the steps and the light client give different headers
header_hash|6.4|the statement names another header hash
time_rule|6.4|the leg's window ends more than 7 days after the header
finality_invalid|9|the finality evidence does not hold for this block
block_authentication|1.1|the caller named another block'''
U='''state|10|no state proof, or a node is missing
verifier_set|6.5|the leg's epoch began and ended inside the deciding block, so no block's end state shows its verifier set
header_full|6.4|no step reaches a named header
effects_format|7.5|the release has an effect format that this version cannot read
block_authentication|1.1|nothing shows that the deciding block is on the chain
finality_level|8|below the level the caller asked for
authority|8|the caller asked who approved, and the file does not show it'''
f=lambda t,v:[dict(zip(("name","section","rule"),l.split('|')),verdict=v) for l in t.split('\n')]
a=f(R,'refused')+f(U,'unverifiable')
open(S+'refusals.json','w',newline='\n').write(json.dumps(a,indent=1)+'\n')
m='# zkev/1: every refusal\n\nGenerated from `refusals.json`. The section is that of `ZKEV1.md`. `block_authentication` has both verdicts: refused when the caller names another block, unverifiable when nobody names one.\n'
for v,t in (('refused','Refused: the file is wrong'),('unverifiable','Unverifiable: something is not shown')):
    m+=f'\n## {t}\n\n| Name | Section | When |\n|---|---|---|\n'+''.join(f"| `{x['name']}` | {x['section']} | {x['rule']} |\n" for x in a if x['verdict']==v)
open(S+'REFUSALS.md','w',newline='\n',encoding='utf-8').write(m)
# ---- schemas
hx=lambda n:{"type":"string","pattern":"^0x[0-9a-f]{%d}$"%(2*n)}
H32,AD,HX=hx(32),hx(20),{"type":"string","pattern":"^0x([0-9a-f]{2})*$"}
N={"type":"string","pattern":"^(0|[1-9][0-9]{0,77})$"}
T={"type":"string","pattern":"^[ -~]{0,4096}$"}
o=lambda **p:{"type":"object","additionalProperties":False,"required":sorted(p),"properties":p}
nul=lambda s:{"anyOf":[{"type":"null"},s]}
ar=lambda s,**k:dict({"type":"array","items":s},**k)
it=lambda a,b:{"type":"integer","minimum":a,"maximum":b}
c=lambda v:{"const":v}
ref=lambda n:{"$ref":"#/$defs/"+n}
sch={"$schema":"https://json-schema.org/draft/2020-12/schema","title":"zkev/1 core, container and additions",
"description":"Shape only. ZKEV1.md section 4 says how each field is checked. JSON Schema cannot express the canonical encoding (2.1) or the node order (2.2).",
"oneOf":[ref("core"),ref("file")],
"$defs":{
 "inclusion":o(header=HX,index=it(0,2**31),logIndex=it(0,2**31),nodes=ar(HX,maxItems=8192)),
 "receipt":o(anchor=H32,entries=ar(o(hash=H32,right={"type":"boolean"}))),
 "step":{"oneOf":[o(**{"kind":c("direct"),"from":N,"to":N,"programA":H32,"programB":H32,"proofA":nul(HX),"proofB":nul(HX),"publicValues":HX}),o(**{"kind":c("wrapped"),"from":N,"to":N})]},
 "core":o(format=c("zkev/1"),release=o(id=T,sha256=H32),leg=o(chainId=N,kernel=AD,kind=it(1,2),legIndex=it(0,15),txHash=H32),intent=o(transaction=HX),
  kernel=o(creationHash=H32,principalUrl=T,controlUrl=T,launchVerifiers=ar(AD),launchCodeHashes=ar(H32)),
  authorization=o(status={"enum":["proven_on_chain","not_proven_on_chain","verifier_not_in_release"]},adapter=nul(AD),anchor=nul(AD),lightClient=nul(AD),event=nul(ref("inclusion")),steps=ar(ref("step"),maxItems=4096),accumulateReceipt=nul(ref("receipt"))),
  outcome=o(status={"enum":["executed","not_executed"]},reason={"enum":[None,"epoch_moved","after_tx_unused","window_passed"]},block=HX,parent=nul(HX),event=nul(ref("inclusion")),epochs=ar(o(salt=H32,txHash=H32)),predecessor=nul(o(transaction=HX,accumulateReceipt=ref("receipt")))),
  state=nul(o(nodes=ar(HX,maxItems=8192)))),
 "addition":o(core=H32,evidence=HX,format=c("zkev-add/1"),kind=c("finality"),level=it(2,3)),
 "file":o(format=c("zkev-file/1"),core=ref("core"),additions=ar(ref("addition")))}}
open(S+'zkev1.schema.json','w',newline='\n').write(json.dumps(sch,indent=1)+'\n')
row=o(**{**{k:AD for k in("adapter","anchor","lightClient","verifierA","verifierB")},**{k:H32 for k in("adapterCodeHash","anchorCodeHash","lightClientCodeHash","verifierACodeHash","verifierBCodeHash","chainIdHash","intentProgramA","intentProgramB","stepProgramA","stepProgramB")},
 "aggProgramA":nul(H32),"aggProgramB":nul(H32),"chainId":N,"partition":T,"minHeaderHeight":N,"requiredFlags":it(0,29),"allowedExecutorVersions":ar(it(1,255),minItems=1),
 "checkpoint":o(height=N,headerHash=H32,nextValsHash=H32,timeSeconds=N,timeNanos=N)})
off=ar(it(0,24576),minItems=1)
rs={"$schema":"https://json-schema.org/draft/2020-12/schema","title":"certen-release-list/1","description":"ZKEV1.md section 5. Written by tools/zkev/gen_release.py from records.",
 **o(format=c("certen-release-list/1"),releases=ar(o(id=T,validFrom=N,deployments=ar(row,minItems=1),effectAsserter={"type":"null"},
 kernels=ar(o(creationCode=HX,creationHash=H32,runtimeCode=HX,deployer=AD,salt=H32,principalHashOffsets=off,controlHashOffsets=off),minItems=1)),minItems=1))}
open(S+'release.schema.json','w',newline='\n').write(json.dumps(rs,indent=1)+'\n')
print(len(a))
