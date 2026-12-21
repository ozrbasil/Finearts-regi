/* User panel: registration and My Dashboard */
const session = requireRole("team");
const MAX_IND = 4;
const MAX_ATH = 3; // at most this many Athletics items per participant
const MAX_MEMBERS = 50;
let comps = [], classes = [], inds = [], grps = [];
let groupCounts = {}; // how many groups each group item has
let settings = { editingEnabled: false, registrationOpen: { games: true, athletics: true } };
let lastState = "", formKey = "", editingIndId = null, editingGrpId = null;
let regCat = "games"; // which registration screen is open: "games" or "athletics"
const CAT_TITLE = { games: "Games - Individual and Group Registration", athletics: "Athletics - Individual and Group Registration" };

const classLabel = (cls, year) => year ? `${cls} - ${year}` : cls;

// Position as an ordinal: 1 -> 1st, 2 -> 2nd, 3 -> 3rd, 11 -> 11th.
const ord = (n) => { const v = n % 100; return n + (["th", "st", "nd", "rd"][(v - 20) % 10] || ["th", "st", "nd", "rd"][v] || "th"); };

/* Competitions are split into Games and Athletics. Each category has its own individual and group lists. */
const CATS = [{ key: "games", label: "Games" }, { key: "athletics", label: "Athletics" }];
const compCat = (c) => c.category === "athletics" ? "athletics" : "games";

// Checkboxes for one type ("individual" or "group"), under a Games heading and an Athletics heading.
// selected: names already ticked. taken(name): true greys the box out.
// onlyCat: when given (registration screens), only that category's list is shown.
function compBoxes(type, inputName, selected = [], taken = () => false, onlyCat = null, single = false) {
  const known = new Set(comps.filter(c => c.type === type).map(c => c.name));
  // Names the admin has since removed stay visible when editing, so saving does not drop them silently.
  const extra = selected.filter(n => !known.has(n));
  const groups = CATS.filter(cat => !onlyCat || cat.key === onlyCat).map(cat => ({
    label: cat.label,
    names: comps.filter(c => c.type === type && compCat(c) === cat.key).map(c => c.name),
  }));
  if (extra.length && !onlyCat) groups.push({ label: "Other", names: extra });
  const box = (n) => {
    const isTaken = taken(n);
    const c = comps.find(x => x.type === type && x.name === n);
    const size = type === "group" && c?.totalMembers ? `<small class="hint">· up to ${c.totalMembers} team members</small>` : "";
    const full = type === "group" && c?.maxGroups && (groupCounts[n] || 0) >= c.maxGroups && !selected.includes(n);
    const cap = type === "group" && c?.maxGroups ? `<small class="hint">· ${full ? "full" : `${c.maxGroups - (groupCounts[n] || 0)} of ${c.maxGroups} left`}</small>` : "";
    return `<label class="${isTaken ? "taken" : ""}"><input type="${single ? "radio" : "checkbox"}" name="${inputName}" value="${esc(n)}"${selected.includes(n) ? " checked" : ""}${isTaken ? " disabled" : ""}><span>${esc(n)}${isTaken ? " (already registered)" : ""}</span>${size}${cap}</label>`;
  };
  return groups.map(g => `<div class="cat-block"><h4 class="cat-title">${g.label}</h4><div class="checks">${
    g.names.length ? g.names.map(box).join("") : `<span class="hint">No competitions yet.</span>`
  }</div></div>`).join("");
}

function showView(v) {
  const isReg = v === "games" || v === "athletics";
  if (isReg) regCat = v;
  $("vRegistration").classList.toggle("hidden", !isReg);
  $("vDashboard").classList.toggle("hidden", v !== "dashboard");
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.view === v));
  renderAll();
}

function renderAll() {
  renderRegState();
  renderTeamForms();
  refreshClassFields();
  applyGroupTaken();
  renderDash();
}

async function refresh() {
  try {
    const s = await api("GET", "/api/state");
    Object.assign(teamNames, s.teamNames || {});
    hideNote();
    const snap = JSON.stringify(s);
    if (snap === lastState) return;
    lastState = snap;
    comps = s.comps.sort(byOrder);
    classes = (s.classes || []).sort(byOrder);
    inds = s.inds;
    grps = s.grps;
    groupCounts = s.groupCounts || {};
    settings = s.settings;
    renderAll();
  } catch (err) {
    showNote("Connection problem: " + err.message);
  }
}

/* ----- Class and year dropdowns: only the classes the admin has added ----- */
function clsOptions(sel) {
  return `<option value="">Choose class</option>` +
    classes.map(c => `<option value="${esc(c.name)}"${c.name === sel ? " selected" : ""}>${esc(c.name)}</option>`).join("");
}

function yearOptions(clsName, sel) {
  const c = classes.find(x => x.name === clsName);
  return `<option value="">Choose year</option>` +
    (c ? c.years.map(y => `<option value="${esc(y)}"${y === sel ? " selected" : ""}>${esc(y)}</option>`).join("") : "");
}

// Rebuilds every class and year dropdown from the current list, keeping what is already picked.
function refreshClassFields() {
  document.querySelectorAll("select.clsSel").forEach(s => {
    const v = s.value;
    s.innerHTML = clsOptions(v);
    s.value = v;
  });
  document.querySelectorAll("select.yrSel").forEach(s => {
    const c = s.closest(".pair").querySelector("select.clsSel").value;
    const v = s.value;
    s.innerHTML = yearOptions(c, v);
    s.value = v;
  });
}

// When a class is picked, its years appear in the year dropdown next to it.
document.addEventListener("change", (e) => {
  if (!e.target.matches("select.clsSel")) return;
  e.target.closest(".pair").querySelector("select.yrSel").innerHTML = yearOptions(e.target.value, "");
});

function renderRegState() {
  $("regTitle").textContent = CAT_TITLE[regCat];
  const open = settings.registrationOpen[regCat];
  $("regClosed").classList.toggle("hidden", open);
  document.querySelectorAll("#indForm button[type=submit], #grpForm button[type=submit]")
    .forEach(b => { b.disabled = !open; });
}

// Competition dropdown for a registration screen: only this category's competitions, like Class and Year.
// taken(name): true disables the option (already registered by this team).
function compOptions(type, cat, taken = () => false) {
  const list = comps.filter(c => c.type === type && compCat(c) === cat);
  return `<option value="">Choose competition</option>` + list.map(c => {
    const n = c.name;
    const gc = groupCounts[n] || 0;
    const full = type === "group" && c.maxGroups && gc >= c.maxGroups;
    const isTaken = taken(n);
    const size = type === "group" && c.totalMembers ? ` · up to ${c.totalMembers} team members` : "";
    const cap = type === "group" && c.maxGroups ? ` · ${full ? "full" : `${c.maxGroups - gc} of ${c.maxGroups} left`}` : "";
    const note = isTaken ? " (already registered)" : "";
    return `<option value="${esc(n)}"${isTaken || full ? " disabled" : ""}>${esc(n)}${note}${size}${cap}</option>`;
  }).join("");
}

function renderTeamForms() {
  const taken = new Set(session ? grps.filter(g => g.team === session.team).flatMap(g => g.comps).filter(onceOnly) : []);
  // Rebuild the dropdowns but keep whatever is already chosen.
  const fill = (sel, html) => { const v = sel.value; sel.innerHTML = html; sel.value = v; };
  fill($("iComp"), compOptions("individual", regCat));
  fill($("gComp"), compOptions("group", regCat, n => taken.has(n)));
  if (!$("memberList").children.length) { addMemberRow(); addMemberRow(); }
}

// Group competitions this team has already registered are greyed out so they cannot be picked again.
// A group item with a maximum can be taken by the same team again (up to the maximum); other group items only once per team.
const onceOnly = (n) => { const c = comps.find(x => x.type === "group" && x.name === n); return !(c && c.maxGroups); };

function applyGroupTaken() {
  renderTeamForms();
}

function addMemberRow() {
  const row = document.createElement("div");
  row.className = "mrow";
  row.innerHTML = `<input type="text" class="mem" placeholder="Member name">
    <span class="pair" style="display:contents">
      <select class="memCls clsSel" aria-label="Member class">${clsOptions("")}</select>
      <select class="memYr yrSel" aria-label="Member year">${yearOptions("", "")}</select>
    </span>
    <button type="button" class="btn ghost sm" aria-label="Remove member">✕</button>`;
  row.querySelector("button").addEventListener("click", () => {
    if ($("memberList").children.length > 1) row.remove();
  });
  $("memberList").appendChild(row);
}

/* ----- Dashboard: Games and Athletics each list their own registrations ----- */
// Category of a competition. A name the admin has since removed falls back to Games, so it is never hidden.
function catOf(type, name) {
  const c = comps.find(x => x.type === type && x.name === name);
  return c ? compCat(c) : "games";
}

// This team's registrations that have at least one competition in the category.
function regsFor(cat) {
  const t = session.team;
  const I = inds.filter(x => x.team === t && x.comps.some(n => catOf("individual", n) === cat)).sort(byOrder);
  const G = grps.filter(x => x.team === t && x.comps.some(n => catOf("group", n) === cat));
  return { I, G };
}

// Only the competitions of this category are listed in the table. Editing still shows the whole record.
const shownComps = (names, type, cat) => names.filter(n => catOf(type, n) === cat);

// Edit state is keyed by category and id, so a record listed in two categories opens in one place only.
const regKey = (cat, id) => cat + "|" + id;

function indTable(I, cat, canEdit) {
  if (!I.length) return `<div class="empty">No individual participants yet.</div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Position</th><th>Name</th><th>Class</th><th>Competitions</th>${canEdit ? "<th></th>" : ""}</tr></thead><tbody>
    ${I.map((p, i) => canEdit && editingIndId === regKey(cat, p.id) ? editRow(p, i, cat) : `<tr><td data-label="Position">${ord(i + 1)}</td><td data-label="Name">${esc(p.name)}</td><td data-label="Class">${esc(classLabel(p.cls, p.year))}</td>
    <td data-label="Competitions"><div class="chips">${shownComps(p.comps, "individual", cat).map(c => `<span class="chip">${esc(c)}</span>`).join("")}</div></td>
    ${canEdit ? `<td data-label=""><div class="acts"><button class="btn ghost sm" type="button" data-ind-act="edit" data-cat="${cat}" data-id="${p.id}">Edit</button><button class="btn ghost sm danger" type="button" data-ind-act="remove" data-cat="${cat}" data-id="${p.id}">Remove</button></div></td>` : ""}</tr>`).join("")}
    </tbody></table></div>`;
}

function editRow(p, i, cat) {
  return `<tr>
    <td>${ord(i + 1)}</td>
    <td><input type="text" id="eName" value="${esc(p.name)}"></td>
    <td><span class="pair" style="display:flex;gap:6px">
      <select id="eCls" class="clsSel">${clsOptions(p.cls)}</select>
      <select id="eYr" class="yrSel">${yearOptions(p.cls, p.year)}</select></span></td>
    <td>${compBoxes("individual", "eComp", p.comps)}</td>
    <td><div class="acts"><button class="btn sm" type="button" data-ind-act="save" data-cat="${cat}" data-id="${p.id}">Save</button>
    <button class="btn ghost sm" type="button" data-ind-act="cancel" data-cat="${cat}">Cancel</button></div></td></tr>`;
}

function grpCards(G, cat, canEdit) {
  if (!G.length) return `<div class="empty">No groups registered yet.</div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Team Leader</th><th>Class</th><th>Members</th><th>Competitions</th>${canEdit ? "<th></th>" : ""}</tr></thead><tbody>
    ${G.map(g => canEdit && editingGrpId === regKey(cat, g.id) ? grpEditRow(g, cat) : `<tr><td data-label="Team Leader">${esc(g.leader)}</td><td data-label="Class">${esc(classLabel(g.leaderCls, g.leaderYear))}</td>
    <td data-label="Members">${g.members.map(m => `<div>${esc(m.name)} <span class="hint">· ${esc(classLabel(m.cls, m.year))}</span></div>`).join("")}</td>
    <td data-label="Competitions"><div class="chips">${shownComps(g.comps, "group", cat).map(c => `<span class="chip">${esc(c)}</span>`).join("")}</div></td>
    ${canEdit ? `<td data-label=""><div class="acts"><button class="btn ghost sm" type="button" data-grp-act="edit" data-cat="${cat}" data-id="${g.id}">Edit</button><button class="btn ghost sm danger" type="button" data-grp-act="remove" data-cat="${cat}" data-id="${g.id}">Remove</button></div></td>` : ""}</tr>`).join("")}
    </tbody></table></div>`;
}

// Names, classes, years, members and competitions can change. Competitions this team already holds in another group are disabled.
function grpEditRow(g, cat) {
  // Competitions this team already holds in another group are greyed out.
  const takenElsewhere = new Set(grps.filter(x => x.team === g.team && x.id !== g.id).flatMap(x => x.comps).filter(onceOnly));
  const compBoxesHtml = compBoxes("group", "gComp", g.comps, n => takenElsewhere.has(n));
  return `<tr>
    <td><input type="text" id="geLeader" value="${esc(g.leader)}"></td>
    <td><span class="pair" style="display:flex;gap:6px">
      <select id="geLeaderCls" class="clsSel">${clsOptions(g.leaderCls)}</select>
      <select id="geLeaderYr" class="yrSel">${yearOptions(g.leaderCls, g.leaderYear)}</select></span></td>
    <td><div class="gemList">${g.members.map(m => `<div class="gemRow" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">
      <input type="text" class="geMem" value="${esc(m.name)}">
      <span class="pair" style="display:flex;gap:6px">
        <select class="geMemCls clsSel">${clsOptions(m.cls)}</select>
        <select class="geMemYr yrSel">${yearOptions(m.cls, m.year)}</select></span>
        <button type="button" class="btn ghost sm danger" data-gem-act="removeMember" aria-label="Remove member">✕</button></div>`).join("")}</div>
      <div style="margin-top:6px"><button type="button" class="btn ghost sm" data-grp-act="addmem">+ Add member</button></div></td>
    <td>${compBoxesHtml}</td>
    <td><div class="acts"><button class="btn sm" type="button" data-grp-act="save" data-cat="${cat}" data-id="${g.id}">Save</button>
    <button class="btn ghost sm" type="button" data-grp-act="cancel" data-cat="${cat}">Cancel</button></div></td></tr>`;
}

// A blank row for a member the user is adding during an edit. It can be removed again before saving.
function newGemRow() {
  const div = document.createElement("div");
  div.className = "gemRow new";
  div.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px";
  div.innerHTML = `<input type="text" class="geMem" placeholder="Member name">
    <span class="pair" style="display:flex;gap:6px">
      <select class="geMemCls clsSel" aria-label="Member class">${clsOptions("")}</select>
      <select class="geMemYr yrSel" aria-label="Member year">${yearOptions("", "")}</select></span>
    <button type="button" class="btn ghost sm danger" data-gem-act="removeMember" aria-label="Remove member">✕</button>`;
  return div;
}

function renderDash() {
  if (!session) return;
  const t = session.team;
  if (!settings.editingEnabled) { editingIndId = null; editingGrpId = null; }
  const allI = inds.filter(x => x.team === t), allG = grps.filter(x => x.team === t);
  $("roleLabel").textContent = teamName(t);
  $("dashLead").textContent = "Showing registrations for " + teamName(t) + " only.";
  $("sInd").textContent = allI.length;
  $("sGrp").textContent = allG.length;
  $("sReg").textContent = allI.length + allG.length;
  $("dashRegs").innerHTML = CATS.map(cat => {
    const { I, G } = regsFor(cat.key);
    return `<div class="dash-cat">
      <h2 class="dash-cat-title">${cat.label}</h2>
      <h3 class="sec">Individual participants</h3>
      ${indTable(I, cat.key, settings.editingEnabled)}
      <h3 class="sec">Groups</h3>
      ${grpCards(G, cat.key, settings.editingEnabled)}
    </div>`;
  }).join("");
}

/* ----- Events ----- */
document.querySelectorAll(".nav").forEach(b => b.addEventListener("click", () => showView(b.dataset.view)));
$("logout").addEventListener("click", signOut);

document.querySelectorAll(".type-opt").forEach(btn => btn.addEventListener("click", () => {
  const g = btn.dataset.type === "group";
  document.querySelectorAll(".type-opt").forEach(b => b.classList.toggle("on", b === btn));
  $("indForm").classList.toggle("hidden", g);
  $("grpForm").classList.toggle("hidden", !g);
}));

$("indForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!settings.registrationOpen[regCat]) return toast("Registration is stopped by the admin");
  const name = $("iName").value.trim(), cls = $("iClass").value, year = $("iYr").value;
  const chosen = $("iComp").value ? [$("iComp").value] : [];
  if (!name) return;
  if (!cls || !year) return toast("Choose a class and year");
  if (chosen.length !== 1) return toast("Choose one competition for each registration");
  try {
    await api("POST", "/api/individuals", { name, cls, year, comps: chosen });
    $("indForm").reset();
    refreshClassFields();
    $("indMsg").textContent = "Participant added.";
    setTimeout(() => $("indMsg").textContent = "", 2500);
    refresh();
  } catch (err) { toast(err.message); }
});

$("addMember").addEventListener("click", addMemberRow);

$("grpForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!settings.registrationOpen[regCat]) return toast("Registration is stopped by the admin");
  const leader = $("gLeader").value.trim(), leaderCls = $("gLeaderCls").value, leaderYear = $("gLeaderYr").value;
  const members = [...document.querySelectorAll(".mrow")]
    .map(r => ({
      name: r.querySelector(".mem").value.trim(),
      cls: r.querySelector(".memCls").value,
      year: r.querySelector(".memYr").value,
    }))
    .filter(m => m.name || m.cls || m.year);
  const chosen = $("gComp").value ? [$("gComp").value] : [];
  if (!members.length) return toast("Add at least one team member");
  if (!leader) return;
  if (!leaderCls || !leaderYear) return toast("Choose the leader's class and year");
  if (members.some(m => !m.name || !m.cls || !m.year)) return toast("Each member needs a name, class and year");
  if (chosen.length !== 1) return toast("Choose one group competition for each registration");
  try {
    await api("POST", "/api/groups", { leader, leaderCls, leaderYear, members, comps: chosen });
    $("grpForm").reset();
    $("memberList").innerHTML = "";
    addMemberRow();
    addMemberRow();
    refreshClassFields();
    $("grpMsg").textContent = "Group added.";
    setTimeout(() => $("grpMsg").textContent = "", 2500);
    refresh();
  } catch (err) { toast(err.message); }
});

$("dashRegs").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-ind-act]");
  if (!b) return;
  const act = b.dataset.indAct, id = b.dataset.id, key = regKey(b.dataset.cat, id);
  if (act === "edit") { editingIndId = key; renderDash(); return; }
  if (act === "cancel") { editingIndId = null; renderDash(); return; }
  if (act === "remove") {
    if (!confirm("Remove this participant and all their competitions? This cannot be undone.")) return;
    try {
      await api("DELETE", "/api/individuals/" + id);
      if (editingIndId === key) editingIndId = null;
      toast("Participant removed");
      await refresh();
    } catch (err) { toast(err.message); }
    renderDash();
    return;
  }
  if (act === "save") {
    const name = $("eName").value.trim(), cls = $("eCls").value, year = $("eYr").value;
    const chosen = [...document.querySelectorAll('input[name="eComp"]:checked')].map(c => c.value);
    if (!name) return toast("Name is required");
    if (!cls || !year) return toast("Choose a class and year");
    if (chosen.length !== 1) return toast("Choose one competition for each registration");
    if (chosen.length > MAX_IND) return toast("Maximum 4 items per participant");
    if (chosen.filter(n => catOf("individual", n) === "athletics").length > MAX_ATH) return toast("Maximum 3 athletics items per participant");
    try {
      await api("PATCH", "/api/individuals/" + id, { name, cls, year, comps: chosen });
      editingIndId = null;
      toast("Participant updated");
      await refresh();
    } catch (err) { toast(err.message); }
    renderDash();
  }
});

$("dashRegs").addEventListener("click", async (e) => {
  const rm = e.target.closest("button[data-gem-act='removeMember']");
  if (rm) {
    const list = rm.closest(".gemList");
    rm.closest(".gemRow").remove();
    return;
  }
  const b = e.target.closest("button[data-grp-act]");
  if (!b) return;
  const act = b.dataset.grpAct, id = b.dataset.id, key = regKey(b.dataset.cat, id);
  if (act === "addmem") {
    const list = b.closest("td").querySelector(".gemList");
    if (list.querySelectorAll(".gemRow").length >= MAX_MEMBERS) return toast("Maximum " + MAX_MEMBERS + " members per group");
    list.appendChild(newGemRow());
    return;
  }
  if (act === "edit") { editingGrpId = key; renderDash(); return; }
  if (act === "cancel") { editingGrpId = null; renderDash(); return; }
  if (act === "remove") {
    if (!confirm("Remove this group? This cannot be undone.")) return;
    try {
      await api("DELETE", "/api/groups/" + id);
      if (editingGrpId === key) editingGrpId = null;
      toast("Group removed");
      await refresh();
    } catch (err) { toast(err.message); }
    renderDash();
    return;
  }
  if (act === "save") {
    const leader = $("geLeader").value.trim(), leaderCls = $("geLeaderCls").value, leaderYear = $("geLeaderYr").value;
    const members = [...document.querySelectorAll(".gemRow")]
      .map(r => ({
        name: r.querySelector(".geMem").value.trim(),
        cls: r.querySelector(".geMemCls").value,
        year: r.querySelector(".geMemYr").value,
        blankNew: r.classList.contains("new") && !r.querySelector(".geMem").value.trim()
          && !r.querySelector(".geMemCls").value && !r.querySelector(".geMemYr").value,
      }))
      .filter(m => !m.blankNew)
      .map(({ blankNew, ...m }) => m);
    if (!leader) return toast("Team leader name is required");
    if (!members.length) return toast("Add at least one team member");
    if (!leaderCls || !leaderYear) return toast("Choose the leader's class and year");
    if (members.some(m => !m.name || !m.cls || !m.year)) return toast("Each member needs a name, class and year");
    const chosen = [...document.querySelectorAll('input[name="gComp"]:checked')].map(c => c.value);
    if (chosen.length !== 1) return toast("Choose one group competition for each registration");
    try {
      await api("PATCH", "/api/groups/" + id, { leader, leaderCls, leaderYear, members, comps: chosen });
      editingGrpId = null;
      toast("Group updated");
      await refresh();
    } catch (err) { toast(err.message); }
    renderDash();
  }
});

/* ----- Start ----- */
if (session) {
  $("who").textContent = "Signed in as " + session.username;
  startPolling(refresh);
}
