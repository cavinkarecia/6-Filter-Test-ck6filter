/** Skill screenings: recording, visibility, Business Head decision. Scratch Postgres only. */
import assert from "node:assert/strict";
const url = process.env.TEST_DATABASE_URL || "";
if (process.env.RUN_SKILL_SCREENINGS !== "1" || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.log("SKIP testSkillScreenings — set RUN_SKILL_SCREENINGS=1 and a local TEST_DATABASE_URL");
  process.exit(0);
}
process.env.DATABASE_URL = url;
process.env.REQUIRE_AUTH = "true";
process.env.SESSION_SECRET ||= "test-secret-test-secret-test-secret";
const { initDb, query } = await import("../lib/db.js");
const { callSkillTool } = await import("../lib/skillScreenings.js");
await initDb();
for (const t of ["sf_final_approval","sf_filter6","sf_escalation","sf_decision","sf_idea_version","sf_idea_audit","sf_idea","sf_team_choice"]) await query(`DROP TABLE IF EXISTS ${t}`);
await query(`DELETE FROM org_roster`); await query(`DELETE FROM business_head_teams`); await query(`DELETE FROM users WHERE email LIKE '%@t.test' OR email IN ('ingersal@cavinkare.com','harshini.c@cavinkare.com','sanjai.s@cavinkare.com','kavitha.k@cavinkare.com','navin.d@cavinkare.com')`);
const U = (id, name, role, team) => ({ id, name, email: `${id}@t.test`, role, team });
const users = {
  owner: U("owner","Owner Ow","BM","R&D"), peer: U("peer","Peer Pe","BM","R&D"), other: U("other","Other Ot","BM","CIA"),
  lead: U("lead","Lead Le","BM","R&D"), bh: U("bh","Head He","BH FORUM","R&D"), bhcia: U("bhcia","Head Ci","BH FORUM","CIA"),
  admin: U("admin","Admin Ad","ADMIN","CIA"), dm: U("dm","Dm Em","BM","Digital Marketing"),
};
for (const u of Object.values(users)) await query(`INSERT INTO users (id,name,email,role,team) VALUES ($1,$2,$3,$4,$5)`, [u.id,u.name,u.email,u.role,u.team]);
await query(`INSERT INTO business_head_teams (email,team) VALUES ('bh@t.test','R&D'),('bhcia@t.test','CIA')`);
const ro = (e,n,t,r,m) => query(`INSERT INTO org_roster (email,name,team,org_role,reports_to_email) VALUES ($1,$2,$3,$4,$5)`, [e,n,t,r,m]);
await ro("bh@t.test","Head He","R&D","BUSINESS_HEAD",null);
await ro("lead@t.test","Lead Le","R&D","TEAM_LEAD","bh@t.test");
await ro("owner@t.test","Owner Ow","R&D","MEMBER","lead@t.test");
await ro("peer@t.test","Peer Pe","R&D","MEMBER","lead@t.test");

const sc = (a,b,c,d,e) => Object.fromEntries([a,b,c,d,e].map((s,i)=>[`f${i+1}`,{score:s,reason:`r${i+1}`}]));
const payload = (o={}) => ({ proposition:"Herbal cooling hair oil", division:"Personal Care", inputValues:{Idea:"x"}, scores:sc(12,10,8,14,6), total:50, verdict:"NO-GO", biggestGap:"No evidence", skillVersion:"t1", ...o });
const run = (u,n,a) => callSkillTool(u,n,a);
const rejects = async (p, re) => assert.rejects(p, re);

// shape and arithmetic only
await rejects(run(users.owner,"submit_idea",payload({total:51})), /does not equal/);
await rejects(run(users.owner,"submit_idea",payload({verdict:"MAYBE"})), /verdict/);
await rejects(run(users.owner,"submit_idea",payload({scores:{...sc(1,1,1,1,1),f3:{score:"x"}}, total:4})), /f3/);
// platform does not judge: a verdict that does not match any band is stored as the skill sent it
const odd = await run(users.owner,"submit_idea",payload({verdict:"GO"}));
assert.equal(odd.verdict,"GO");

const a = await run(users.owner,"submit_idea",payload({scores:sc(14,12,12,12,12),total:62,verdict:"WATCH",idempotencyKey:"k1",submitted_by:"x"===1}));
assert.equal(a.version,1); assert.equal(a.team,"R&D"); assert.equal(a.routing.to,"business_head"); assert.equal(a.routing.businessHeads[0].email,"bh@t.test");
const dup = await run(users.owner,"submit_idea",payload({scores:sc(14,12,12,12,12),total:62,verdict:"WATCH",idempotencyKey:"k1"}));
assert.equal(dup.duplicate,true); assert.equal(dup.ideaId,a.ideaId);

// visibility
assert.equal((await run(users.owner,"get_idea",{ideaId:a.ideaId})).untrusted,true);
for (const u of [users.lead, users.bh, users.admin]) assert.equal((await run(u,"get_idea",{ideaId:a.ideaId})).ideaId,a.ideaId);
for (const u of [users.peer, users.other, users.bhcia]) await rejects(run(u,"get_idea",{ideaId:a.ideaId}), /not found/);
const bhList = (await run(users.bh,"list_my_ideas",{})).ideas.map(i=>i.ideaId);
assert.ok(bhList.includes(a.ideaId));
assert.ok(!(await run(users.other,"list_my_ideas",{})).ideas.some(i=>i.ideaId===a.ideaId));

// pending queue and decisions
assert.ok((await run(users.bh,"list_pending_decisions",{})).pending.some(i=>i.ideaId===a.ideaId));
assert.equal((await run(users.bhcia,"list_pending_decisions",{})).pending.length,0);
assert.equal((await run(users.peer,"list_pending_decisions",{})).pending.length,0);
await rejects(run(users.owner,"decide_watch",{ideaId:a.ideaId,decision:"GO",comment:"approving my own"}), /own idea/);
await rejects(run(users.bhcia,"decide_watch",{ideaId:a.ideaId,decision:"GO",comment:"not my team at all"}), /not found/);
await rejects(run(users.admin,"decide_watch",{ideaId:a.ideaId,decision:"GO",comment:"admin but team has a head"}), /not found/);
await rejects(run(users.bh,"decide_watch",{ideaId:a.ideaId,decision:"GO",comment:"short"}), /at least 10/);
const d = await run(users.bh,"decide_watch",{ideaId:a.ideaId,decision:"GO",comment:"Strong case, proceed to Filter 6"});
assert.equal(d.scoreChanged,false);
await rejects(run(users.bh,"decide_watch",{ideaId:a.ideaId,decision:"NO-GO",comment:"changing my mind later"}), /already/);
const g = await run(users.owner,"get_idea",{ideaId:a.ideaId});
assert.equal(g.skillVerdict,"WATCH"); assert.equal(g.verdict,"GO"); assert.equal(g.total,62); assert.equal(g.decision.by,"bh@t.test");
await rejects(run(users.bh,"decide_watch",{ideaId:odd.ideaId,decision:"GO",comment:"not a watch idea here"}), /(WATCH|not found)/);

// new version resets the decision; improve-and-resubmit by owner only
const v2 = await run(users.owner,"submit_idea",payload({ideaId:a.ideaId,scores:sc(15,12,12,12,12),total:63,verdict:"WATCH"}));
assert.equal(v2.version,2);
assert.equal((await run(users.owner,"get_idea",{ideaId:a.ideaId})).verdict,"WATCH");
assert.ok((await run(users.bh,"list_pending_decisions",{})).pending.some(i=>i.ideaId===a.ideaId));
await rejects(run(users.peer,"submit_idea",payload({ideaId:a.ideaId})), /not found/);
assert.equal((await run(users.owner,"get_idea",{ideaId:a.ideaId,version:1})).verdict,"GO");

// no business head for the team: admin decides
const o = await run(users.dm,"submit_idea",payload({verdict:"WATCH",scores:sc(14,12,12,12,12),total:62}));
assert.equal(o.routing.to,"admin");
assert.ok((await run(users.admin,"list_pending_decisions",{})).pending.some(i=>i.ideaId===o.ideaId));
assert.equal((await run(users.admin,"decide_watch",{ideaId:o.ideaId,decision:"NO-GO",comment:"No head mapped, admin call"})).decision,"NO_GO_BH_DECISION");

// filter 6: owner only, stored as submitted, readable by those who can see the idea
await rejects(run(users.bh,"submit_filter6",{ideaId:a.ideaId,verdict:"GO",payload:{n:30},skillVersion:"t1"}), /not found/);
await run(users.owner,"submit_filter6",{ideaId:a.ideaId,verdict:"NO-GO",payload:{lab:{n:30,beat:12}},skillVersion:"t1"});
assert.equal((await run(users.bh,"get_filter6",{ideaId:a.ideaId})).records[0].payload.lab.beat,12);
await rejects(run(users.peer,"get_filter6",{ideaId:a.ideaId}), /not found/);

// profile and directory come from the platform
const p = await run(users.owner,"get_my_profile",{});
assert.equal(p.team,"R&D"); assert.equal(p.orgRole,"MEMBER"); assert.equal(p.reportsTo.email,"lead@t.test"); assert.equal(p.businessHeads[0].email,"bh@t.test");
const dir = await run(users.owner,"get_directory",{});
assert.equal(dir.teams.length,18); assert.equal(dir.teams.find(t=>t.team==="Digital Marketing").businessHeads.length,0);



// R&D as CavinKare really is: Kavitha leads; Ingarsal, Navin and Roopan report to her; Harshini and Sanjai report to Ingarsal.
// The roster holds three tiers, so Harshini and Sanjai sit under Kavitha there. The R&D org chart carries the fourth link.
for (const [id,name,email] of [["sr","Sridhar Rajam","sridhar.r@cavinkare.com"],["kv","K Kavitha","kavitha.k@cavinkare.com"],["ig","G Ingarsal","ingersal@cavinkare.com"],["hc","C Harshini","harshini.c@cavinkare.com"],["sj","Sanjai Kumar Sathiyamoorthy","sanjai.s@cavinkare.com"],["nv","Navin Kumar","navin.d@cavinkare.com"],["rp","Roopan D","roopan.d@cavinkare.com"]])
  await query(`INSERT INTO users (id,name,email,role,team) VALUES ($1,$2,$3,'BM','R&D') ON CONFLICT (email) DO NOTHING`, [id,name,email]);
await query(`INSERT INTO business_head_teams (email,team) VALUES ('sridhar.r@cavinkare.com','R&D') ON CONFLICT DO NOTHING`);
await ro("sridhar.r@cavinkare.com","Sridhar Rajam","R&D","BUSINESS_HEAD",null);
await ro("kavitha.k@cavinkare.com","K Kavitha","R&D","TEAM_LEAD","sridhar.r@cavinkare.com");
for (const [e,n] of [["ingersal","G Ingarsal"],["navin.d","Navin Kumar"],["roopan.d","Roopan D"],["harshini.c","C Harshini"],["sanjai.s","Sanjai Kumar Sathiyamoorthy"]])
  await ro(`${e}@cavinkare.com`,n,"R&D","MEMBER","kavitha.k@cavinkare.com");
const mk = (email,name) => ({id:email.split("@")[0],name,email,role:"BM",team:"R&D"});
const hc = mk("harshini.c@cavinkare.com","C Harshini"), ig = mk("ingersal@cavinkare.com","G Ingarsal"), nv = mk("navin.d@cavinkare.com","Navin Kumar"), kv = mk("kavitha.k@cavinkare.com","K Kavitha"), rp = mk("roopan.d@cavinkare.com","Roopan D"), sj = mk("sanjai.s@cavinkare.com","Sanjai Kumar Sathiyamoorthy"), sr = mk("sridhar.r@cavinkare.com","Sridhar Rajam");
const hcIdea = await run(hc,"submit_idea",payload({proposition:"Harshini idea"}));
const sjIdea = await run(sj,"submit_idea",payload({proposition:"Sanjai idea"}));
const igIdea = await run(ig,"submit_idea",payload({proposition:"Ingarsal idea"}));
const nvIdea = await run(nv,"submit_idea",payload({proposition:"Navin idea"}));
const seen = async (u,id) => { try { await run(u,"get_idea",{ideaId:id}); return true; } catch { return false; } };
assert.equal(await seen(ig,hcIdea.ideaId),true,"Ingarsal sees Harshini");
assert.equal(await seen(ig,sjIdea.ideaId),true,"Ingarsal sees Sanjai");
assert.equal(await seen(kv,hcIdea.ideaId),true,"Kavitha sees Harshini");
assert.equal(await seen(kv,igIdea.ideaId),true,"Kavitha sees Ingarsal");
assert.equal(await seen(kv,nvIdea.ideaId),true,"Kavitha sees Navin");
assert.equal(await seen(sr,hcIdea.ideaId),true,"Sridhar sees all R&D");
assert.equal(await seen(nv,hcIdea.ideaId),false,"Navin does not see Ingarsal's team");
assert.equal(await seen(ig,nvIdea.ideaId),false,"Ingarsal does not see Navin's idea");
assert.equal(await seen(rp,igIdea.ideaId),false,"Roopan does not see Ingarsal's");
assert.equal(await seen(sj,hcIdea.ideaId),false,"Sanjai does not see Harshini's");
assert.equal(await seen(hc,igIdea.ideaId),false,"Harshini does not see her lead's idea");
const igList = (await run(ig,"list_my_ideas",{})).ideas.map(i=>i.ideaId);
assert.ok(igList.includes(hcIdea.ideaId) && igList.includes(sjIdea.ideaId) && !igList.includes(nvIdea.ideaId));
const prof = await run(ig,"get_my_profile",{});
assert.equal(prof.reportsTo.email,"kavitha.k@cavinkare.com");


// ---- shared account: one sign-in, several real people, name + team typed on the form ----
const shared = {id:"shared",name:"CIA Shared",email:"claudecia@t.test",role:"BM",team:"R&D"};
await query(`INSERT INTO users (id,name,email,role,team) VALUES ('shared','CIA Shared','claudecia@t.test','BM','R&D') ON CONFLICT DO NOTHING`);
const s1 = await run(shared,"submit_idea",payload({proposition:"Shared A",submitterName:"harshini c",submitterTeam:"R&D"}));
assert.equal(s1.identityBasis,"declared_matched"); assert.equal(s1.submittedBy,"C Harshini");
const s2 = await run(shared,"submit_idea",payload({proposition:"Shared B",submitterName:"Someone Unknown",submitterTeam:"R&D"}));
assert.equal(s2.identityBasis,"declared_unmatched"); assert.match(s2.identityNote,/not found in the roster/);
const s3 = await run(shared,"submit_idea",payload({proposition:"Shared C"}));
assert.equal(s3.identityBasis,"account");
// named person's reporting line sees it; unrelated people do not; BH of the chosen team sees even unmatched
assert.equal(await seen(ig,s1.ideaId),true,"Ingarsal (lead of Harshini) sees Harshini's shared-account idea");
assert.equal(await seen(kv,s1.ideaId),true,"Kavitha sees it");
assert.equal(await seen(nv,s1.ideaId),false,"Navin does not");
assert.equal(await seen(rp,s1.ideaId),false,"Roopan does not");
assert.equal(await seen(users.bh,s2.ideaId),true,"BH of R&D sees unmatched idea in R&D");
assert.equal(await seen(nv,s2.ideaId),false,"unmatched idea not visible to peers");
const { listSkillIdeasForWeb, getSkillIdeaForWeb } = await import("../lib/skillScreenings.js");
const igWeb = (await listSkillIdeasForWeb(ig)).find(r=>r.ideaId===s1.ideaId);
assert.equal(igWeb.submittedBy,"C Harshini"); assert.equal(igWeb.submittedTeam,"R&D"); assert.equal(igWeb.filterScores.length,5);
assert.ok(!(await listSkillIdeasForWeb(nv)).some(r=>r.ideaId===s1.ideaId));
assert.ok((await run(shared,"list_my_ideas",{submitterName:"C Harshini"})).ideas.every(i=>i.submittedBy==="C Harshini"));
// zero data loss: records cannot be deleted or rewritten
await assert.rejects(query(`DELETE FROM sf_idea WHERE id=$1`,[s1.ideaId]),/cannot be deleted/);
await assert.rejects(query(`DELETE FROM sf_idea_version WHERE idea_id=$1`,[s1.ideaId]),/cannot be deleted/);
await assert.rejects(query(`UPDATE sf_idea_version SET total=1 WHERE idea_id=$1`,[s1.ideaId]),/cannot be changed/);
assert.equal((await query(`SELECT COUNT(*)::int n FROM sf_idea WHERE id=$1`,[s1.ideaId]))[0].n,1);

// ---- Slack-code identity verification on a shared account (Slack stubbed) ----
process.env.SLACK_BOT_TOKEN = "xoxb-test";
const slackPosts = [];
const slackBodies = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const j = (o) => ({ ok: true, status: 200, headers: new Headers(), json: async () => o, text: async () => JSON.stringify(o) });
  if (u.includes("users.lookupByEmail")) {
    const em = new URL(u).searchParams.get("email");
    if (em === "ghost@cavinkare.com") return j({ ok: false, error: "users_not_found" });
    return j({ ok: true, user: { id: "U_" + em.split("@")[0], profile: { real_name: "Slack " + em } } });
  }
  if (u.includes("conversations.open")) return j({ ok: true, channel: { id: "D1" } });
  if (u.includes("chat.postMessage")) { const b = JSON.parse(opts.body); slackPosts.push(b.text); slackBodies.push(b); return j({ ok: true }); }
  return realFetch(url, opts);
};
const sh2 = {id:"shared2",name:"CIA Shared",email:"claudecia2@cavinkare.com",role:"BM",team:"R&D"};
await query(`INSERT INTO users (id,name,email,role,team) VALUES ('shared2','CIA Shared','claudecia2@cavinkare.com','BM','R&D') ON CONFLICT DO NOTHING`);
const lastCode = () => slackPosts.at(-1).match(/code is (\d{6})/)[1];
await rejects(run(sh2,"request_identity_code",{email:"bad"}), /valid/);
const rq = await run(sh2,"request_identity_code",{email:"harshini.c@cavinkare.com"});
assert.equal(rq.sent,true); assert.match(slackPosts.at(-1),/claudecia2@cavinkare.com/);
await rejects(run(sh2,"verify_identity_code",{email:"harshini.c@cavinkare.com",code:"000000"}), /Invalid/);
const ver = await run(sh2,"verify_identity_code",{email:"harshini.c@cavinkare.com",code:lastCode()});
assert.equal(ver.verified,true); assert.equal(ver.name,"C Harshini"); assert.equal(ver.team,"R&D"); assert.ok(ver.identityToken);
await rejects(run(sh2,"verify_identity_code",{email:"harshini.c@cavinkare.com",code:lastCode()}), /Invalid/); // single use
const unknown = await run(sh2,"request_identity_code",{email:"ghost@cavinkare.com"}); // no leak, no DM
assert.equal(unknown.sent,true);
const n0 = slackPosts.length;
const v1 = await run(sh2,"submit_idea",payload({proposition:"Verified idea",identityToken:ver.identityToken,submitterName:"Anyone Else",submitterTeam:"CIA"}));
assert.equal(v1.identityBasis,"verified"); assert.equal(v1.submittedBy,"C Harshini"); assert.equal(v1.team,"R&D");
// verified name/team win over typed ones; leads see it; peers and the bare shared account (as someone else) do not
assert.equal(await seen(ig,v1.ideaId),true,"lead sees verified idea");
assert.equal(await seen(nv,v1.ideaId),false,"unrelated person does not");
assert.equal(((await listSkillIdeasForWeb(hc)).find(r=>r.ideaId===v1.ideaId)||{}).identityBasis,"verified");
// the person, acting through the shared account, sees only their own line
const mine = (await run(sh2,"list_my_ideas",{identityToken:ver.identityToken})).ideas.map(i=>i.ideaId);
assert.ok(mine.includes(v1.ideaId)); assert.ok(!mine.includes(igIdea.ideaId));
const prof2 = await run(sh2,"get_my_profile",{identityToken:ver.identityToken});
assert.equal(prof2.email,"harshini.c@cavinkare.com");
// a token only works on the account it was issued to
await rejects(run(shared,"list_my_ideas",{identityToken:ver.identityToken}), /expired|verify/i);
await rejects(run(sh2,"list_my_ideas",{identityToken:"nope"}), /verify/i);
// versions: the verified person can add a version to their own idea through the shared account
const vv2 = await run(sh2,"submit_idea",payload({proposition:"Verified idea",ideaId:v1.ideaId,identityToken:ver.identityToken,scores:sc(14,12,12,12,12),total:62,verdict:"WATCH"}));
assert.equal(vv2.version,2);
await rejects(run(sh2,"submit_idea",payload({ideaId:v1.ideaId})), /not found/); // unverified shared account cannot edit a verified person's idea
// resubmissions: reasons, locks, limit, history, GO-after-lower routed to the Business Head
{
  const inp = (gap, cogs, extra={}) => ({ "Proposition name":"Resub idea", "Division":"Personal Care", "Category":"Hair oils", "Benchmark":"Dabur", "Declared gap (points, floor 2)":String(gap), "COGS (Rs/unit at scale)":String(cogs), ...extra });
  const base = { proposition:"Resub idea", division:"Personal Care" };
  const r1 = await run(users.peer,"submit_idea",payload({...base,inputValues:inp(2,5.5),scores:sc(8,8,8,9,8),total:41,verdict:"WATCH",fundamentals:{f4:[3,2,3,3,2],categoryGrowth:3}}));
  assert.equal(r1.version,1); assert.equal(r1.resubmissions,0);
  await rejects(run(users.peer,"submit_idea",payload({...base,ideaId:r1.ideaId,inputValues:inp(3,5.5),scores:sc(14,14,14,14,14),total:70,verdict:"GO"})), /specific reason/);
  await rejects(run(users.peer,"submit_idea",payload({...base,ideaId:r1.ideaId,inputValues:inp(2,5.5,{Benchmark:"Parachute"}),changeNotes:{Benchmark:"Changed to a different competitor entirely"},scores:sc(14,14,14,14,14),total:70,verdict:"GO"})), /define the idea/);
  await rejects(run(users.peer,"submit_idea",payload({proposition:"Totally different idea",division:"Personal Care",ideaId:r1.ideaId,inputValues:inp(2,5.5),scores:sc(14,14,14,14,14),total:70,verdict:"GO"})), /new idea/);
  const notes = { "Declared gap (points, floor 2)":"Reformulated with a stronger menthol blend", "COGS (Rs/unit at scale)":"Cheaper coconut oil supplier at scale" };
  const r2 = await run(users.peer,"submit_idea",payload({...base,ideaId:r1.ideaId,inputValues:inp(3,4.8),changeNotes:notes,scores:sc(14,14,14,14,16),total:72,verdict:"GO"}));
  assert.equal(r2.version,2); assert.equal(r2.verdict,"GO","a GO on resubmission stays GO"); assert.equal(r2.skillVerdict,"GO");
  assert.equal(r2.routedBecause,undefined); assert.equal(r2.resubmissions,1); assert.equal(r2.changedFields.length,2);
  assert.equal(r2.routing,null);
  const g2 = await run(users.peer,"get_idea",{ideaId:r1.ideaId});
  assert.equal(g2.resubmissions,1); assert.equal(g2.firstTotal,41); assert.equal(g2.scoreChange,31); assert.equal(g2.trail.length,2);
  assert.equal(g2.changeLog[0].changedFields.length,2); assert.equal(g2.changeLog[0].submittedVerdict,"GO");
  assert.equal(g2.fundamentals.categoryGrowth,3); assert.equal(g2.resubmissionsLeft,1); assert.ok(g2.locksOnResubmit.includes("Benchmark"));
  const li = (await run(users.peer,"list_my_ideas",{})).ideas.find(i=>i.ideaId===r1.ideaId);
  assert.equal(li.resubmissions,1); assert.equal(li.scoreChange,31);
  const r3 = await run(users.peer,"submit_idea",payload({...base,ideaId:r1.ideaId,inputValues:inp(3,4.8),changeNotes:{},scores:sc(14,14,14,14,14),total:70,verdict:"GO"}));
  assert.equal(r3.version,3); assert.equal(r3.resubmissions,2);
  await rejects(run(users.peer,"submit_idea",payload({...base,ideaId:r1.ideaId,inputValues:inp(3,4.8),scores:sc(14,14,14,14,14),total:70,verdict:"GO"})), /resubmissions/);
  const adm = await run(users.admin,"submit_idea",payload({...base,ideaId:r1.ideaId,inputValues:inp(3,4.8),scores:sc(14,14,14,14,14),total:70,verdict:"GO"})).catch(e=>e);
  assert.ok(adm instanceof Error, "admin is not the owner, so cannot add versions to someone else's idea");
  const web = (await listSkillIdeasForWeb(users.bh)).find(r=>r.ideaId===r1.ideaId);
  assert.equal(web.resubmissions,2); assert.equal(web.scoreChange,29); assert.equal(web.trail.length,3);
  const wd = await getSkillIdeaForWeb(users.bh, r1.ideaId);
  assert.equal(wd.changeLog.length,2);
  // a GO that was always GO is not rerouted
  const q1 = await run(users.peer,"submit_idea",payload({proposition:"Always go idea",division:"Personal Care",inputValues:{"Proposition name":"Always go idea"},scores:sc(14,14,14,14,14),total:70,verdict:"GO"}));
  const q2 = await run(users.peer,"submit_idea",payload({proposition:"Always go idea",division:"Personal Care",ideaId:q1.ideaId,inputValues:{"Proposition name":"Always go idea"},scores:sc(15,14,14,14,14),total:71,verdict:"GO"}));
  assert.equal(q2.verdict,"GO"); assert.equal(q2.routedBecause,undefined);
}
// admin-only delete (soft), audit, idempotency freed, hidden everywhere
const { deleteSkillIdeaForWeb, canDeleteIdeas } = await import("../lib/skillScreenings.js");
const adminU = { email:"tanmay.v@cavinkare.com", role:"ADMIN", name:"Tanmay" };
assert.equal(canDeleteIdeas(adminU),true);
assert.equal(canDeleteIdeas({email:"other.admin@cavinkare.com",role:"ADMIN"}),false,"other admins cannot delete");
assert.equal(canDeleteIdeas({email:"tanmay.v@cavinkare.com",role:"BM"}),false);
await rejects(deleteSkillIdeaForWeb(hc, v1.ideaId), /only the platform admin/i);
await rejects(deleteSkillIdeaForWeb(ig, v1.ideaId), /only the platform admin/i);
const lst = await listSkillIdeasForWeb(adminU);
assert.ok(lst.find(r=>r.ideaId===v1.ideaId).canDelete===true);
assert.equal((await listSkillIdeasForWeb(hc)).find(r=>r.ideaId===v1.ideaId).canDelete,false);
assert.equal(typeof lst[0].category,"string"); assert.equal(typeof lst[0].mine,"boolean");
const del = await deleteSkillIdeaForWeb(adminU, v1.ideaId);
assert.equal(del.deleted,true);
assert.ok(!(await listSkillIdeasForWeb(adminU)).some(r=>r.ideaId===v1.ideaId),"gone from admin list");
assert.ok(!(await listSkillIdeasForWeb(hc)).some(r=>r.ideaId===v1.ideaId),"gone from owner list");
assert.equal((await run(sh2,"list_my_ideas",{identityToken:ver.identityToken})).ideas.some(i=>i.ideaId===v1.ideaId),false);
await rejects(run(sh2,"get_idea",{ideaId:v1.ideaId,identityToken:ver.identityToken}), /not found/i);
assert.equal((await query(`SELECT COUNT(*)::int n FROM sf_idea WHERE id=$1`,[v1.ideaId]))[0].n,1,"row kept");
assert.equal((await query(`SELECT COUNT(*)::int n FROM sf_idea_version WHERE idea_id=$1`,[v1.ideaId]))[0].n,2,"versions kept");
assert.equal((await query(`SELECT COUNT(*)::int n FROM sf_idea_audit WHERE idea_id=$1 AND action='delete'`,[v1.ideaId]))[0].n,1,"audit kept");
await rejects(query(`DELETE FROM sf_idea WHERE id=$1`,[v1.ideaId]), /cannot be deleted/);
await rejects(query(`DELETE FROM sf_idea_audit`), /cannot be deleted/);
await rejects(query(`UPDATE sf_idea_version SET verdict='GO' WHERE idea_id=$1`,[v1.ideaId]), /cannot be changed/);
await rejects(deleteSkillIdeaForWeb(adminU, v1.ideaId), /not found/i);
// in-chat logs and stats view: same visibility as the platform page, small note for Claude, data for the view
{
  const { callSkillTool, SKILL_TOOLS } = await import("../lib/skillScreenings.js");
  assert.ok(SKILL_TOOLS.some((t) => t.name === "open_logs_view" && t._meta?.ui?.resourceUri === "ui://six-filter-test/logs-v24.html"));
  for (const who of [users.peer, users.bh, users.admin]) {
    const web = await listSkillIdeasForWeb(who);
    const out = await run(who, "open_logs_view", {});
    assert.ok(out.__ui, "view payload present");
    assert.equal(out.__ui.matching, web.length, "same ideas as the platform page");
    assert.deepEqual(new Set(out.__ui.ideas.map((i) => i.id)), new Set(web.map((i) => i.ideaId)));
    assert.equal(out.__ui.stats.total, web.length);
    assert.equal(out.__ui.stats.go + out.__ui.stats.watch + out.__ui.stats.nogo, web.length);
    assert.ok(!JSON.stringify(out.note || "").includes("reportMarkdown"));
  }
  const st = await run(users.admin, "open_logs_view", { view: "stats", verdict: "GO" });
  assert.equal(st.__ui.view, "stats"); assert.ok(st.__ui.ideas.every((i) => i.v === "GO"));
  // first screen: verify, then menu; stats carry insights and a hierarchy tree
  const h0 = await run(users.peer, "open_home", {});
  assert.equal(h0.__ui.view, "verify");
  const h1 = await run(sh2, "open_home", { identityToken: ver.identityToken });
  assert.equal(h1.__ui.view, "menu"); assert.ok(h1.__ui.me.name && h1.__ui.me.email, "name and email shown");
  assert.ok(SKILL_TOOLS.some((t) => t.name === "open_home" && t._meta?.ui?.resourceUri === "ui://six-filter-test/logs-v24.html"));
  assert.equal(h1.__ui.token, ver.identityToken, "page gets the session token back, so it never asks again");
  assert.equal(h0.__ui.token, undefined);
  assert.equal((await run(sh2, "open_logs_view", { identityToken: ver.identityToken, view: "logs" })).__ui.token, ver.identityToken);
  assert.equal((await run(users.admin, "open_logs_view", { view: "logs" })).__ui.token, undefined);
  const sa = (await run(users.admin, "open_logs_view", { view: "stats" })).__ui.stats;
  assert.ok(Array.isArray(sa.insights) && sa.insights.length >= 1);
  assert.ok(Array.isArray(sa.hierarchy));
  const sumTop = sa.hierarchy.reduce((x, n) => x + n.n, 0);
  assert.equal(sumTop, sa.total, "every visible idea sits somewhere in the hierarchy exactly once");
  const sp = (await run(users.peer, "open_logs_view", { view: "stats" })).__ui.stats;
  assert.equal(sp.hierarchy.reduce((x, n) => x + n.n, 0), sp.total);
  // score bands (dashboard labels only): six bands that add up to the visible ideas; scope line; reality check
  for (const u of [users.peer, users.bh, users.admin]) {
    const b = (await run(u, "open_logs_view", { view: "stats" })).__ui.stats;
    assert.equal(b.bands.length, 6);
    assert.deepEqual(b.bands.map((x) => x.key), ["excellent", "good", "average", "bad", "verybad", "pathetic"]);
    assert.equal(b.bands.reduce((x, y) => x + y.n, 0), b.total, "every idea sits in exactly one band");
    assert.ok(b.scope && Array.isArray(b.reality) && b.reality.length >= 1);
    assert.equal(b.bandsByTeam.reduce((x, y) => x + y.n, 0), b.total);
  }
  {
    const { BANDS } = await import("../lib/skillLogsView.js");
    const at = (x) => BANDS.find((b) => b.test(x)).key;
    assert.deepEqual([80.5, 80, 60, 59.9, 50, 49.9, 30, 29.9, 20, 19.9, 0].map(at),
      ["excellent", "good", "good", "average", "average", "bad", "bad", "verybad", "verybad", "pathetic", "pathetic"]);
  }
  // open an idea to change it: the server pre-fills the form, Claude never has to read the values
  {
    const mine = (await listSkillIdeasForWeb(users.peer)).find((r) => r.mine) || (await listSkillIdeasForWeb(users.peer))[0];
    const f = await run(users.peer, "open_input_form", { ideaName: String(mine.proposition).slice(0, 8) });
    assert.ok(f.__ui?.form?.ideaId === mine.ideaId || f.__ui?.form, "form payload present");
    if (f.__ui.form.ideaId) {
      assert.ok(f.__ui.form.values && Object.keys(f.__ui.form.values).length > 0, "saved answers pre-filled by the server");
      assert.match(f.note, /Do NOT list or repeat/);
    }
    await rejects(run(users.bh, "open_input_form", { ideaId: mine.ideaId }), /own ideas|not found/i);
    const plain = await run(users.peer, "open_input_form", {});
    assert.equal(plain.shown, true);
  }
  const lim = await run(users.admin, "open_logs_view", { limit: 20 });
  assert.ok(lim.__ui.shown <= 20);
}
// person not in the roster: verify, pick a team from the list (with Business Head names), kept for next time
{
  const em = "newbie@cavinkare.com";
  await run(sh2, "request_identity_code", { email: em });
  const nv2 = await run(sh2, "verify_identity_code", { email: em, code: lastCode() });
  assert.equal(nv2.verified, true); assert.equal(nv2.needsTeam, true);
  const h = await run(sh2, "open_home", { identityToken: nv2.identityToken });
  assert.equal(h.__ui.needsTeam, true); assert.equal(h.__ui.teams.length, 18);
  assert.ok(h.__ui.teams.every((x) => x.team && "businessHead" in x));
  assert.match(h.note, /Set my team/);
  const list = await run(sh2, "set_my_team", { identityToken: nv2.identityToken });
  assert.equal(list.options.length, 18);
  await rejects(run(sh2, "set_my_team", { identityToken: nv2.identityToken, team: "Made Up Team" }), /listed teams/);
  await rejects(run(sh2, "set_my_team", { team: "PC" }), /verify|expired|identityToken/i);
  const saved = await run(sh2, "set_my_team", { identityToken: nv2.identityToken, team: "PC" });
  assert.equal(saved.team, "PC");
  const h2 = await run(sh2, "open_home", { identityToken: nv2.identityToken });
  assert.ok(!h2.__ui.needsTeam); assert.equal(h2.__ui.me.team, "PC");
  const idea = await run(sh2, "submit_idea", payload({ proposition: "Newbie idea", identityToken: nv2.identityToken }));
  assert.equal(idea.team, "PC"); assert.equal(idea.identityBasis, "verified");
  // chosen once: a later verification already has the team
  await run(sh2, "request_identity_code", { email: em });
  const again = await run(sh2, "verify_identity_code", { email: em, code: lastCode() });
  assert.equal(again.team, "PC"); assert.equal(again.needsTeam, false);
  // a person whose team comes from the roster cannot change it
  await rejects(run(sh2, "set_my_team", { identityToken: ver.identityToken, team: "CC" }), /roster/);
}
// downloads: built on the server, same visibility rules as the page
{
  const { handleSkillIdeas } = await import("../lib/skillIdeasApi.js");
  const call = async (user, method, url, body) => {
    const chunks = []; const hdr = {};
    const req = { method, url, user, on(ev, fn) { if (ev === "data" && body) fn(JSON.stringify(body)); if (ev === "end") fn(); return this; }, destroy() {} };
    const res = { statusCode: 0, setHeader: (k, v) => { hdr[k] = v; }, end: (b) => chunks.push(b), locals: {} };
    await handleSkillIdeas(req, res);
    return { status: res.statusCode, hdr, body: Buffer.concat(chunks.map((c) => Buffer.from(c))) };
  };
  const id = (await listSkillIdeasForWeb(users.peer))[0].ideaId;
  const a = await call(users.peer, "GET", `/api/skill-ideas?id=${id}&download=output`);
  assert.equal(a.status, 200); assert.equal(a.body.subarray(0, 4).toString(), "%PDF"); assert.match(a.hdr["Content-Disposition"], /attachment; filename=".*output\.pdf"/);
  assert.equal((await call(users.peer, "GET", `/api/skill-ideas?id=${id}&download=inputs-xlsx`)).status, 200);
  assert.equal((await call(users.bh, "GET", `/api/skill-ideas?id=${id}&download=inputs`)).status, 200);
  assert.notEqual((await call(users.other || users.admin, "GET", `/api/skill-ideas?id=${id}&download=bad`)).status, 200);
  assert.equal((await call(users.peer, "POST", "/api/skill-ideas", { download: "month-output", ids: [id], month: "2026-12" })).status, 403, "month export is admin only");
}

// ---- escalate an exception to the Business Head (Slack message with Approve and Reject links) ----
{
  const { decideEscalation, escalationForToken } = await import("../lib/skillScreenings.js");
  const nog = await run(users.owner,"submit_idea",payload({proposition:"Exception test one",scores:sc(8,8,8,8,8),total:40,verdict:"NO-GO",idempotencyKey:"esc1"}));
  const goIdea = await run(users.owner,"submit_idea",payload({proposition:"Already go idea",scores:sc(14,14,14,14,14),total:70,verdict:"GO",idempotencyKey:"esc0"}));
  await rejects(run(users.owner,"escalate_to_business_head",{ideaId:goIdea.ideaId}), /already a GO/);
  await rejects(run(users.peer,"escalate_to_business_head",{ideaId:nog.ideaId}), /not found/);
  const pre = await run(users.owner,"escalate_to_business_head",{ideaName:"Exception test one"});
  assert.equal(pre.needsConfirmation,true); assert.equal(pre.businessHeads[0].email,"bh@t.test"); assert.ok(pre.businessHeads[0].name);
  const before = slackBodies.length;
  await rejects(run(users.owner,"escalate_to_business_head",{ideaId:nog.ideaId,confirm:true,reason:"short"}), /at least 10/);
  assert.equal(slackBodies.length,before,"nothing sent without a reason");
  const sent = await run(users.owner,"escalate_to_business_head",{ideaId:nog.ideaId,confirm:true,filter:"F2",reason:"Margin was computed at the wrong trade deduction"});
  assert.equal(sent.recorded,true); assert.equal(sent.sentTo[0].email,"bh@t.test");
  const body = slackBodies.at(-1); const btns = body.blocks.find(b=>b.type==="actions").elements;
  assert.deepEqual(btns.map(b=>b.text.text),["Approve","Reject"]); assert.match(JSON.stringify(body.blocks),/Exception test one/); assert.match(JSON.stringify(body.blocks),/40 \/ 100/);
  const tok = new URL(btns[0].url).searchParams.get("t"); assert.match(btns[0].url,/\/bh-review\?t=[a-f0-9]{48}&d=GO$/); assert.match(btns[1].url,/&d=NO-GO$/);
  const pend = (await run(users.bh,"list_pending_decisions",{})).pending.map(i=>i.ideaId); assert.ok(pend.includes(nog.ideaId),"escalated NO-GO shows in the Business Head queue");
  const g1 = await run(users.owner,"get_idea",{ideaId:nog.ideaId}); assert.equal(g1.escalation.status,"pending"); assert.equal(g1.verdictBasis,"awaiting_business_head"); assert.equal(g1.skillVerdict,"NO-GO");
  await rejects(run(users.owner,"escalate_to_business_head",{ideaId:nog.ideaId,confirm:true,reason:"asking again right now"}), /already waiting/);
  assert.equal((await escalationForToken(tok)).proposition,"Exception test one"); assert.equal(await escalationForToken("x".repeat(48)),null);
  await rejects(decideEscalation(tok,"GO","short"), /at least 10/);
  await rejects(decideEscalation("0".repeat(48),"GO","a long enough comment"), /not valid/);
  const dd = await decideEscalation(tok,"NO-GO","Verdict stands, margin is not credible"); assert.equal(dd.decision,"rejected");
  await rejects(decideEscalation(tok,"GO","changing my mind after that"), /already/);
  const g2 = await run(users.owner,"get_idea",{ideaId:nog.ideaId}); assert.equal(g2.escalation.status,"rejected"); assert.ok(pre.businessHeads.map(h=>h.name).includes(g2.escalation.decidedBy)); assert.equal(sent.sentTo.length,pre.businessHeads.length); assert.equal(g2.verdict,"NO-GO"); assert.equal(g2.total,40);
  // approve path: the exception is granted, the skill's own verdict and score stay on record
  const nog2 = await run(users.owner,"submit_idea",payload({proposition:"Exception test two",scores:sc(9,9,9,9,9),total:45,verdict:"NO-GO",idempotencyKey:"esc2"}));
  await run(users.owner,"escalate_to_business_head",{ideaId:nog2.ideaId,confirm:true,filter:"ALL",reason:"New costing from Finance changes the case"});
  const tok2 = new URL(slackBodies.at(-1).blocks.find(b=>b.type==="actions").elements[0].url).searchParams.get("t");
  assert.equal((await decideEscalation(tok2,"GO","Approved as an exception, proceed")).decision,"approved");
  const row = (await listSkillIdeasForWeb(users.owner)).find(r=>r.ideaId===nog2.ideaId);
  assert.equal(row.verdict,"GO"); assert.equal(row.skillVerdict,"NO-GO"); assert.equal(row.escalation.status,"approved"); assert.equal(row.total,45);
  // a BH cannot escalate for a team with no head
  const dmIdea = await run(users.dm,"submit_idea",payload({proposition:"No head idea",scores:sc(8,8,8,8,8),total:40,verdict:"NO-GO",idempotencyKey:"esc3"}));
  await rejects(run(users.dm,"escalate_to_business_head",{ideaId:dmIdea.ideaId}), /No Business Head/);
  // the page behind the Slack buttons
  {
    const { handleBhReview } = await import("../lib/bhReview.js");
    const { EventEmitter } = await import("node:events");
    const hit = async (method, path, form) => {
      const req = new EventEmitter(); req.method = method; req.url = path;
      const out = { status: 0, body: "", headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = String(b || ""); } };
      const p = handleBhReview(req, Object.defineProperty(out, "statusCode", { set(v) { out.status = v; }, get() { return out.status; } }));
      if (form) { req.emit("data", new URLSearchParams(form).toString()); }
      req.emit("end"); const handled = await p; return { handled, ...out };
    };
    const n3 = await run(users.owner,"submit_idea",payload({proposition:"Exception page idea",scores:sc(8,8,8,8,8),total:40,verdict:"NO-GO",idempotencyKey:"esc4"}));
    await run(users.owner,"escalate_to_business_head",{ideaId:n3.ideaId,confirm:true,filter:"F5",reason:"Revenue bridge was entered wrongly"});
    const t3 = new URL(slackBodies.at(-1).blocks.find(b=>b.type==="actions").elements[1].url).searchParams.get("t");
    assert.equal((await hit("GET","/api/other")).handled,false);
    const g = await hit("GET",`/bh-review?t=${t3}&d=NO-GO`); assert.equal(g.status,200); assert.match(g.body,/Exception page idea/); assert.match(g.body,/Approve/); assert.match(g.body,/Reject/);
    assert.equal((await hit("GET","/bh-review?t=nope")).status,404);
    const bad = await hit("POST","/bh-review",{t:t3,d:"GO",comment:"short"}); assert.equal(bad.status,400); assert.match(bad.body,/at least 10/);
    assert.equal((await run(users.owner,"get_idea",{ideaId:n3.ideaId})).escalation.status,"pending","a GET or a bad POST decides nothing");
    const ok = await hit("POST","/bh-review",{t:t3,d:"NO-GO",comment:"Rejected, the revenue bridge does not hold"}); assert.equal(ok.status,200); assert.match(ok.body,/Rejected/);
    assert.match((await hit("GET",`/bh-review?t=${t3}`)).body,/Already decided/);
  }
}

// ---- final approval after Filter 6 PASS (Slack + /final-review; no scoring) ----
{
  const { decideFinalApproval, finalApprovalForToken, summarizeFilter6Payload } = await import("../lib/finalApproval.js");
  const { handleFinalReview } = await import("../lib/finalReview.js");
  const { EventEmitter } = await import("node:events");
  const hit = async (method, path, form) => {
    const req = new EventEmitter(); req.method = method; req.url = path;
    const out = { status: 0, body: "", headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = String(b || ""); } };
    const p = handleFinalReview(req, Object.defineProperty(out, "statusCode", { set(v) { out.status = v; }, get() { return out.status; } }));
    if (form) { req.emit("data", new URLSearchParams(form).toString()); }
    req.emit("end"); const handled = await p; return { handled, ...out };
  };
  const sum = summarizeFilter6Payload({
    tests: [{ name: "Lab", result: "Pass" }, { name: "Consumer", result: "Pass" }, { name: "Pack", result: "Pass" }],
    values: [{ name: "size", status: "VERIFIED" }, { name: "claim", status: "NOT EVIDENCED" }, { name: "price", status: "CONTRADICTED" }],
    finalReview: "Ready for launch after evidence review.",
  });
  assert.equal(sum.counts.VERIFIED, 1); assert.equal(sum.counts.CONTRADICTED, 1); assert.equal(sum.counts["NOT EVIDENCED"], 1);

  const failIdea = await run(users.owner, "submit_idea", payload({ proposition: "Final fail gate", scores: sc(14,14,14,14,14), total: 70, verdict: "GO", idempotencyKey: "fa0" }));
  await run(users.owner, "submit_filter6", { ideaId: failIdea.ideaId, verdict: "FAIL", payload: { tests: [] }, skillVersion: "t1" });
  await rejects(run(users.owner, "send_final_report_to_business_head", { ideaId: failIdea.ideaId }), /PASS/);

  const passIdea = await run(users.owner, "submit_idea", payload({ proposition: "Final pass idea", scores: sc(14,14,14,14,14), total: 70, verdict: "GO", idempotencyKey: "fa1" }));
  await rejects(run(users.owner, "send_final_report_to_business_head", { ideaId: passIdea.ideaId }), /PASS/);
  await run(users.owner, "submit_filter6", {
    ideaId: passIdea.ideaId,
    verdict: "PASS",
    payload: {
      tests: [{ name: "Lab", result: "Pass" }, { name: "Consumer", result: "Borderline" }, { name: "Pack", result: "Pass" }],
      values: [{ name: "claim", status: "VERIFIED" }, { name: "price", status: "NOT EVIDENCED" }],
      finalReview: "Evidence holds for a controlled launch.",
    },
    skillVersion: "t1",
  });
  await rejects(run(users.peer, "send_final_report_to_business_head", { ideaId: passIdea.ideaId }), /not found|own ideas/);
  const pre = await run(users.owner, "send_final_report_to_business_head", { ideaId: passIdea.ideaId });
  assert.equal(pre.needsConfirmation, true); assert.equal(pre.businessHeads[0].email, "bh@t.test");
  const before = slackBodies.length;
  const sent = await run(users.owner, "send_final_report_to_business_head", { ideaId: passIdea.ideaId, confirm: true });
  assert.equal(sent.recorded, true); assert.equal(sent.sentTo[0].email, "bh@t.test"); assert.ok(slackBodies.length > before);
  const body = slackBodies.at(-1); const btns = body.blocks.find((b) => b.type === "actions").elements;
  assert.deepEqual(btns.map((b) => b.text.text), ["Approve", "Reject"]);
  assert.match(btns[0].url, /\/final-review\?t=[a-f0-9]{48}&d=APPROVE$/);
  assert.match(btns[1].url, /&d=REJECT$/);
  assert.match(JSON.stringify(body.blocks), /Final pass idea/);
  assert.match(JSON.stringify(body.blocks), /VERIFIED/);
  const tok = new URL(btns[0].url).searchParams.get("t");
  const g1 = await run(users.owner, "get_idea", { ideaId: passIdea.ideaId });
  assert.equal(g1.finalApproval.status, "Pending"); assert.ok(g1.finalApproval.by);
  const web = (await listSkillIdeasForWeb(users.owner)).find((r) => r.ideaId === passIdea.ideaId);
  assert.equal(web.filter6Pass, true); assert.equal(web.finalApproval.status, "Pending");
  await rejects(run(users.owner, "send_final_report_to_business_head", { ideaId: passIdea.ideaId, confirm: true }), /already Pending|resend/);
  const resent = await run(users.owner, "send_final_report_to_business_head", { ideaId: passIdea.ideaId, confirm: true, resend: true });
  assert.equal(resent.recorded, true);
  const tok2 = new URL(slackBodies.at(-1).blocks.find((b) => b.type === "actions").elements[0].url).searchParams.get("t");
  assert.notEqual(tok2, tok);
  assert.equal((await finalApprovalForToken(tok)).superseded, true);
  await rejects(decideFinalApproval(tok, "APPROVE", "old link should not work now"), /replaced|newer/);
  assert.equal((await finalApprovalForToken(tok2)).proposition, "Final pass idea");
  await rejects(decideFinalApproval(tok2, "APPROVE", "short"), /at least 10/);
  // expiry
  const { createHash } = await import("node:crypto");
  const th = createHash("sha256").update(tok2).digest("hex");
  await query(`UPDATE sf_final_approval SET expires_at = NOW() - INTERVAL '1 day' WHERE token_hash = $1`, [th]);
  await rejects(decideFinalApproval(tok2, "APPROVE", "comment long enough for expiry"), /expired/);
  await query(`UPDATE sf_final_approval SET expires_at = NOW() + INTERVAL '14 days' WHERE token_hash = $1`, [th]);
  const dd = await decideFinalApproval(tok2, "APPROVE", "Approved after Filter 6 evidence review");
  assert.equal(dd.decision, "approved");
  await rejects(decideFinalApproval(tok2, "REJECT", "changing my mind after that"), /already/);
  const g2 = await run(users.owner, "get_idea", { ideaId: passIdea.ideaId });
  assert.equal(g2.finalApproval.status, "Approved"); assert.match(g2.finalApproval.comment, /evidence review/);
  assert.equal(g2.total, 70, "final approval never changes the stored score");
  // public page
  const pageIdea = await run(users.owner, "submit_idea", payload({ proposition: "Final page idea", scores: sc(14,14,14,14,14), total: 70, verdict: "GO", idempotencyKey: "fa2" }));
  await run(users.owner, "submit_filter6", {
    ideaId: pageIdea.ideaId,
    verdict: "PASS",
    payload: { tests: [{ name: "Lab", result: "Ok" }], values: [{ name: "x", status: "VERIFIED" }], finalReview: "Page review text here." },
    skillVersion: "t1",
  });
  await run(users.admin, "send_final_report_to_business_head", { ideaId: pageIdea.ideaId, confirm: true });
  const t3 = new URL(slackBodies.at(-1).blocks.find((b) => b.type === "actions").elements[1].url).searchParams.get("t");
  assert.equal((await hit("GET", "/api/other")).handled, false);
  const g = await hit("GET", `/final-review?t=${t3}&d=REJECT`);
  assert.equal(g.status, 200); assert.match(g.body, /Final page idea/); assert.match(g.body, /Approve/); assert.match(g.body, /Reject/); assert.match(g.body, /Page review text/);
  assert.equal((await hit("GET", "/final-review?t=nope")).status, 404);
  const bad = await hit("POST", "/final-review", { t: t3, d: "APPROVE", comment: "short" });
  assert.equal(bad.status, 400); assert.match(bad.body, /at least 10/);
  assert.equal((await run(users.owner, "get_idea", { ideaId: pageIdea.ideaId })).finalApproval.status, "Pending");
  const ok = await hit("POST", "/final-review", { t: t3, d: "REJECT", comment: "Rejected, evidence gaps remain open" });
  assert.equal(ok.status, 200); assert.match(ok.body, /Rejected/);
  assert.match((await hit("GET", `/final-review?t=${t3}`)).body, /Already decided/);
  assert.equal((await run(users.owner, "get_idea", { ideaId: pageIdea.ideaId })).finalApproval.status, "Rejected");
}

globalThis.fetch = realFetch;
// untouched platform tables
assert.equal((await query(`SELECT COUNT(*)::int n FROM propositions`))[0].n,0);
console.log("skill screenings: all checks passed");
process.exit(0);
