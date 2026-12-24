import test from "node:test";
import assert from "node:assert/strict";
import { deletionPlan } from "../scripts/withdrawal.mjs";

test("offline removal preserves unrelated data, queue and lock and refuses shared owner deletion",()=>{
  const member={familyId:"a",userId:"id",subject:"me",role:"OWNER"};
  const rows=[
    {pk:"USER#me",sk:"WITHDRAWAL"},{pk:"WITHDRAWALS",sk:"me"},
    {pk:"USER#me",sk:"MEMBER#a",...member},{pk:"FAMILY#a",sk:"MEMBER#id",...member},
    {pk:"FAMILY#a",sk:"META"},{pk:"CHILD#c",sk:"META",familyId:"a"},
    {pk:"FAMILY#b",sk:"META"},{pk:"FEEDBACK",sk:"1",subject:"other"}
  ];
  const plan=deletionPlan(rows,"me");
  assert.deepEqual(plan.remove.map(row=>row.pk),["FAMILY#a","CHILD#c"]);
  assert.equal(plan.final.length,2);
  rows.push({pk:"FAMILY#a",sk:"MEMBER#other",role:"PARENT"});
  assert.throws(()=>deletionPlan(rows,"me"),/ownership/);
  rows[2].role=rows[3].role="PARENT";
  rows.at(-1).role="OWNER";
  assert.deepEqual(deletionPlan(rows,"me").remove,[]);
});
