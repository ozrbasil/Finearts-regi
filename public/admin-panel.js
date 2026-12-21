/* Admin panel: competitions, classes, controls, registrations, teams */
const session = requireRole("admin");
let comps = [], classes = [], inds = [], grps = [], teamCreds = [];
let settings = { editTeams: [], registrationOpen: { games: true, athletics: true } };
let lastState = "";
let adminTeam = "", compTab = "individual", compCat = "games", editingId = null, pendingDel = null;
let editingClassId = null;
let showClassId = null; // class whose team checkboxes are open
let pendingClassDel = null, pendingYearDel = null;
let editingTeam = null, pendingReset = false;
let editDraft = null; // unsaved team ticks for "Edit participants"
let groupCounts = {}; // how many groups each group item has

const VIEWS = { comps: "vComps", classes: "vClasses", controls: "vControls", adminRegs: "vAdminRegs", teams: "vTeams" };

// On-screen class label: "Bcom finance - 1st". Older records without a year show just the class.
const classLabel = (cls, year) => year ? `${cls} - ${year}` : cls;

// Position as an ordinal: 1 -> 1st, 2 -> 2nd, 3 -> 3rd, 11 -> 11th.
const ord = (n) => { const v = n % 100; return n + (["th", "st", "nd", "rd"][(v - 20) % 10] || ["th", "st", "nd", "rd"][v] || "th"); };

// Export class cell: "3rd Year, Bcom Finance". Older records without a year show just the class.
const exportClass = (cls, year) => year ? `${year} Year, ${cls}` : cls;

function showView(v) {
  Object.entries(VIEWS).forEach(([k, id]) => $(id).classList.toggle("hidden", k !== v));
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.view === v));
  renderAll();
}

function renderAll() {
  renderComps();
  renderClasses();
  renderControls();
  renderAdminRegs();
  renderTeams();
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
    teamCreds = s.teams;
    groupCounts = s.groupCounts || {};
    settings = s.settings;
    renderAll();
  } catch (err) {
    showNote("Connection problem: " + err.message);
  }
}

/* ----- Competitions ----- */
const compCategory = (c) => c.category === "athletics" ? "athletics" : "games";
const CAT_LABEL = { games: "Games", athletics: "Athletics" };

function renderComps() {
  document.querySelectorAll("[data-tab]").forEach(t => t.classList.toggle("on", t.dataset.tab === compTab));
  document.querySelectorAll("[data-cat]").forEach(t => t.classList.toggle("on", t.dataset.cat === compCat));
  $("newTotal").classList.toggle("hidden", compTab !== "group");
  $("newMax").classList.toggle("hidden", compTab !== "group");
  const list = comps.filter(c => c.type === compTab && compCategory(c) === compCat);
  $("compList").innerHTML = list.length ? list.map(c => {
    if (editingId === c.id) return `<div class="item"><input type="text" id="editIn" value="${esc(c.name)}">${compTab === "group" ? `<input type="number" id="editTotal" min="1" max="50" value="${c.totalMembers || ""}" placeholder="Max team members (1 to 50)"><input type="number" id="editMax" min="1" max="200" value="${c.maxGroups || ""}" placeholder="Max groups (blank = no limit)">` : ""}
      <div class="acts"><button class="btn sm" type="button" data-act="save" data-id="${c.id}">Save</button>
      <button class="btn ghost sm" type="button" data-act="cancel">Cancel</button></div></div>`;
    return `<div class="item"><span>${esc(c.name)}${compTab === "group" && c.totalMembers ? ` <span class="hint">· up to ${c.totalMembers} team members</span>` : ""}${compTab === "group" && c.maxGroups ? ` <span class="hint">· ${groupCounts[c.name] || 0} of ${c.maxGroups} groups</span>` : ""}</span><div class="acts">
      <button class="btn ghost sm" type="button" data-act="edit" data-id="${c.id}">Edit</button>
      <button class="btn ghost sm danger" type="button" data-act="del" data-id="${c.id}">${pendingDel === c.id ? "Confirm remove" : "Remove"}</button>
      </div></div>`;
  }).join("") : `<div class="empty" style="border:0">No ${CAT_LABEL[compCat]} ${compTab} competitions yet.</div>`;
}

const dupe = (name, id) => comps.some(c => c.type === compTab && c.id !== id && c.name.toLowerCase() === name.toLowerCase());

/* ----- Classes and years ----- */
const classTaken = (name, id) => classes.some(c => c.id !== id && c.name.toLowerCase() === name.toLowerCase());

// "1st, 2nd, 3rd" becomes ["1st", "2nd", "3rd"]. Blanks and repeats are removed.
function parseYears(text) {
  return [...new Set(text.split(",").map(s => s.trim()).filter(Boolean))];
}

// Teams that can see a class. A class with no team list is shown to every team.
const TEAM_NUMBERS = [1, 2, 3, 4];
const teamsOf = (c) => c.teams || TEAM_NUMBERS;
const teamsLabel = (c) => {
  const t = teamsOf(c);
  if (t.length === TEAM_NUMBERS.length) return "All teams";
  if (!t.length) return "No team";
  return t.map(teamName).join(", ");
};

function renderClasses() {
  $("classList").innerHTML = classes.length ? classes.map(c => {
    if (editingClassId === c.id) return `<div class="item" style="flex-wrap:wrap;gap:8px">
      <input type="text" id="clsEditName" value="${esc(c.name)}" placeholder="Class name">
      <input type="text" id="clsEditYears" value="${esc(c.years.join(", "))}" placeholder="Years e.g. 1st, 2nd, 3rd">
      <div class="acts"><button class="btn sm" type="button" data-cact="save" data-id="${c.id}">Save</button>
      <button class="btn ghost sm" type="button" data-cact="cancel">Cancel</button></div></div>`;

    const yearChips = c.years.map(y => {
      const confirming = pendingYearDel && pendingYearDel.id === c.id && pendingYearDel.year === y;
      const removeBtn = c.years.length > 1
        ? ` <button class="btn ghost sm danger" type="button" style="padding:0 6px;font-size:11px;border:0" data-cact="delyear" data-id="${c.id}" data-year="${esc(y)}">${confirming ? "Confirm" : "Remove"}</button>`
        : "";
      return `<span class="chip">${esc(y)}${removeBtn}</span>`;
    }).join("");

    const row = `<div class="item" style="flex-wrap:wrap;gap:8px">
      <span style="flex:1;min-width:160px"><strong>${esc(c.name)}</strong><br><span class="hint">Shown to: ${esc(teamsLabel(c))}</span></span>
      <div class="chips">${yearChips}</div>
      <div class="acts"><button class="btn ghost sm" type="button" data-cact="show" data-id="${c.id}">${showClassId === c.id ? "Hide" : "Show"}</button>
      <button class="btn ghost sm" type="button" data-cact="edit" data-id="${c.id}">Edit</button>
      <button class="btn ghost sm danger" type="button" data-cact="delcls" data-id="${c.id}">${pendingClassDel === c.id ? "Confirm remove" : "Remove"}</button></div></div>`;

    if (showClassId !== c.id) return row;
    return `<div>${row}
      <div class="item" style="flex-wrap:wrap;gap:12px;justify-content:flex-start;background:var(--panel2)">
        <span class="hint">Show "${esc(c.name)}" to:</span>
        ${TEAM_NUMBERS.map(n => `<label style="display:flex;gap:6px;align-items:center;margin:0;color:var(--text)"><input type="checkbox" class="teamTick" value="${n}"${teamsOf(c).includes(n) ? " checked" : ""} style="width:auto;flex:none"> ${teamName(n)}</label>`).join("")}
        <div class="acts"><button class="btn sm" type="button" data-cact="teamsave" data-id="${c.id}">Save</button>
        <button class="btn ghost sm" type="button" data-cact="teamcancel">Cancel</button></div></div></div>`;
  }).join("") : `<div class="empty" style="border:0">No classes yet. Add one below.</div>`;
}

/* ----- Controls ----- */
function renderControls() {
  CATS.forEach(cat => {
    const open = settings.registrationOpen[cat.key];
    $(`reg-${cat.key}-status`).textContent = open
      ? `Open: users can add new ${cat.label} participants.`
      : `Stopped: users cannot add new ${cat.label} participants.`;
    $(`reg-${cat.key}-stop`).classList.toggle("hidden", !open);
    $(`reg-${cat.key}-continue`).classList.toggle("hidden", open);
  });

  const ticked = editDraft ?? settings.editTeams;
  const allOn = TEAM_NUMBERS.every(n => ticked.includes(n));
  $("editStatus").textContent = settings.editTeams.length
    ? `Enabled for: ${settings.editTeams.map(teamName).join(", ")}.`
    : "Disabled for all teams.";
  const box = (attrs, label) => `<label style="display:flex;gap:6px;align-items:center;margin:0;color:var(--text)"><input type="checkbox" ${attrs} style="width:auto;flex:none"> ${label}</label>`;
  $("editTeamChecks").innerHTML =
    box(`id="editAll"${allOn ? " checked" : ""}`, "All Teams") +
    TEAM_NUMBERS.map(n => box(`class="editTick" value="${n}"${ticked.includes(n) ? " checked" : ""}`, teamName(n))).join("");
  $("btnEditSave").classList.toggle("hidden", editDraft === null);
  const mg = settings.maxGroupsPerTeam;
  $("maxGroupsStatus").textContent = mg
    ? `Each team can register for up to ${mg} group items.`
    : "No limit on group items per team.";
  if (document.activeElement !== $("maxGroupsInput")) $("maxGroupsInput").value = mg || "";
  $("btnReset").textContent = pendingReset ? "Confirm reset" : "Reset";
}

/* ----- Teams ----- */
function renderTeams() {
  const rows = [1, 2, 3, 4].map(n => {
    const t = teamCreds.find(x => x.team === n) || { team: n, username: "" };
    const number = "Team " + String(n).padStart(2, "0");
    if (editingTeam === n) return `<tr><td>${number}</td>
      <td><input type="text" id="tName" value="${esc(t.displayName || "")}" placeholder="Blank = ${number}" maxlength="40"></td>
      <td><input type="text" id="tUser" value="${esc(t.username)}"></td>
      <td><input type="password" id="tPass" placeholder="New password (blank = keep)" autocomplete="new-password"></td>
      <td><div class="acts"><button class="btn sm" type="button" data-tact="save" data-id="${n}">Save</button>
      <button class="btn ghost sm" type="button" data-tact="cancel">Cancel</button></div></td></tr>`;
    return `<tr><td>${number}</td><td>${esc(t.displayName || "-")}</td><td>${esc(t.username)}</td><td><span class="hint">••••••••</span></td>
      <td><button class="btn ghost sm" type="button" data-tact="edit" data-id="${n}">Edit</button></td></tr>`;
  }).join("");
  $("teamTable").innerHTML = `<table><thead><tr><th>Team</th><th>Team name</th><th>Username</th><th>Password</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

/* ----- Registrations ----- */
// Value of the "All Teams" option. Each team option uses its team number.
const ALL_TEAMS = "all";
const isAllTeams = () => adminTeam === ALL_TEAMS;

// Games and Athletics each get their own section. A name the admin has since removed counts as Games.
const CATS = [{ key: "games", label: "Games" }, { key: "athletics", label: "Athletics" }];
const catOf = (type, name) => {
  const c = comps.find(x => x.type === type && x.name === name);
  return c ? compCategory(c) : "games";
};

// Registrations for the selected option: one team, or every team grouped by team.
const scopeInds = () => (isAllTeams() ? inds : inds.filter(x => x.team === Number(adminTeam)))
  .slice().sort((a, b) => (a.team - b.team) || byOrder(a, b));
const scopeGrps = () => (isAllTeams() ? grps : grps.filter(x => x.team === Number(adminTeam)))
  .slice().sort((a, b) => a.team - b.team);

// One category's view of the registrations. A record appears in each category it has competitions in,
// and only that category's competitions are listed on it (in the table and in the download).
const indsFor = (cat) => scopeInds()
  .filter(p => p.comps.some(n => catOf("individual", n) === cat))
  .map(p => ({ ...p, comps: p.comps.filter(n => catOf("individual", n) === cat) }));
const grpsFor = (cat) => scopeGrps()
  .filter(g => g.comps.some(n => catOf("group", n) === cat))
  .map(g => ({ ...g, comps: g.comps.filter(n => catOf("group", n) === cat) }));

function indListTable(I, showTeam) {
  if (!I.length) return `<div class="empty">No individual participants yet.</div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Position</th>${showTeam ? "<th>Team</th>" : ""}<th>Name</th><th>Class</th><th>Competitions</th></tr></thead><tbody>
    ${I.map((p, i) => `<tr><td data-label="Position">${ord(i + 1)}</td>${showTeam ? `<td data-label="Team">${teamName(p.team)}</td>` : ""}<td data-label="Name">${esc(p.name)}</td><td data-label="Class">${esc(classLabel(p.cls, p.year))}</td>
    <td data-label="Competitions"><div class="chips">${p.comps.map(c => `<span class="chip">${esc(c)}</span>`).join("")}</div></td></tr>`).join("")}
    </tbody></table></div>`;
}

function grpListCards(G, showTeam) {
  if (!G.length) return `<div class="empty">No groups registered yet.</div>`;
  return `<div class="table-wrap"><table><thead><tr>${showTeam ? "<th>Team</th>" : ""}<th>Team Leader</th><th>Class</th><th>Members</th><th>Competitions</th></tr></thead><tbody>
    ${G.map(g => `<tr>${showTeam ? `<td data-label="Team">${teamName(g.team)}</td>` : ""}<td data-label="Team Leader">${esc(g.leader)}</td><td data-label="Class">${esc(classLabel(g.leaderCls, g.leaderYear))}</td>
    <td data-label="Members">${g.members.map(m => `<div>${esc(m.name)} <span class="hint">· ${esc(classLabel(m.cls, m.year))}</span></div>`).join("")}</td>
    <td data-label="Competitions"><div class="chips">${g.comps.map(c => `<span class="chip">${esc(c)}</span>`).join("")}</div></td></tr>`).join("")}
    </tbody></table></div>`;
}

function renderAdminRegs() {
  const sel = $("teamSel");
  {  // rebuilt each time so renamed teams show their new names
    sel.innerHTML = `<option value="">Select Team</option><option value="${ALL_TEAMS}">All Teams</option>` +
      [1, 2, 3, 4].map(n => `<option value="${n}">${teamName(n)}</option>`).join("");
  }
  sel.value = adminTeam;
  if (!adminTeam) { $("adminOut").innerHTML = `<div class="empty">Select a team to see its registrations.</div>`; return; }
  const showTeam = isAllTeams();
  // Format dropdown + Download button for one table (key is "games|ind", "games|grp", ...).
  const dl = (key, count) => `<span class="acts">
        <select data-fmt-for="${key}" aria-label="Download format">
          <option value="csv">1 - CSV</option>
          <option value="pdf">2 - PDF</option>
        </select>
        <button class="btn ghost sm" type="button" data-dl="${key}" ${count ? "" : "disabled"}>Download</button></span>`;
  $("adminOut").innerHTML = CATS.map(cat => {
    const I = indsFor(cat.key), G = grpsFor(cat.key);
    return `<div style="margin-bottom:28px">
      <h2 class="dash-cat-title">${cat.label}</h2>
      <div class="sec"><span>Individual participants (${I.length})</span>${dl(`${cat.key}|ind`, I.length)}</div>
      ${indListTable(I, showTeam)}
      <div class="sec"><span>Groups (${G.length})</span>${dl(`${cat.key}|grp`, G.length)}</div>
      ${grpListCards(G, showTeam)}
    </div>`;
  }).join("");
}

// Export: only the Class cell changes, to "Year, Class" (e.g. "3rd Year, Bcom Finance").
// Column layout and the Members format are unchanged. Team column shows each row's own team.
function indRows(cat) {
  const rows = [["Name", "Class", "Team", "Competition"]];
  indsFor(cat).forEach(p =>
    rows.push([p.name, exportClass(p.cls, p.year), teamName(p.team), p.comps.join(", ")]));
  return rows;
}

function grpRows(cat) {
  const rows = [["Team Leader", "Leader Class", "Members", "Team Name", "Competition"]];
  grpsFor(cat).forEach(g =>
    rows.push([
      g.leader,
      exportClass(g.leaderCls, g.leaderYear),
      g.members.map(m => `${m.name} (${m.cls})`).join("; "),
      teamName(g.team),
      g.comps.join(", ")
    ]));
  return rows;
}

const csvCell = (v) => `"${String(v).replace(/"/g, '""')}"`;

/* ----- Events ----- */
document.querySelectorAll(".nav").forEach(b => b.addEventListener("click", () => showView(b.dataset.view)));
$("logout").addEventListener("click", signOut);

document.querySelectorAll("[data-tab]").forEach(t => t.addEventListener("click", () => {
  compTab = t.dataset.tab; editingId = null; pendingDel = null; renderComps();
}));
document.querySelectorAll("[data-cat]").forEach(t => t.addEventListener("click", () => {
  compCat = t.dataset.cat; editingId = null; pendingDel = null; renderComps();
}));

$("compList").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const id = b.dataset.id, act = b.dataset.act;
  if (act === "edit") { editingId = id; pendingDel = null; renderComps(); $("editIn")?.focus(); return; }
  if (act === "cancel") { editingId = null; renderComps(); return; }
  try {
    if (act === "save") {
      const name = $("editIn").value.trim();
      if (!name) return toast("Name cannot be empty");
      if (dupe(name, id)) return toast("That competition already exists");
      const body = { name };
      if (compTab === "group") {
        const t = Number($("editTotal").value);
        if (!Number.isInteger(t) || t < 1 || t > 50) return toast("Maximum team members must be 1 to 50");
        body.totalMembers = t;
        const mx = $("editMax").value.trim();
        if (mx && !(Number.isInteger(Number(mx)) && Number(mx) >= 1 && Number(mx) <= 200)) {
          return toast("Maximum groups must be a whole number from 1 to 200, or left blank");
        }
        body.maxGroups = mx ? Number(mx) : null;
      }
      await api("PATCH", "/api/competitions/" + id, body);
      editingId = null;
      toast("Competition updated");
    }
    if (act === "del") {
      if (pendingDel !== id) { pendingDel = id; renderComps(); return; }
      await api("DELETE", "/api/competitions/" + id);
      pendingDel = null;
      toast("Competition removed");
    }
    await refresh();
  } catch (err) { toast(err.message); }
  renderComps();
});

// Adds one competition per line. Blank lines, spaces and repeated names are ignored.
// Names that already exist for this tab are skipped and left in the box so they can be fixed.
$("addComp").addEventListener("submit", async (e) => {
  e.preventDefault();
  const lines = $("newComps").value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return toast("Enter at least one competition name");
  const total = Number($("newTotal").value);
  const maxRaw = $("newMax").value.trim();
  const maxGroups = maxRaw ? Number(maxRaw) : null;
  if (compTab === "group" && maxRaw && !(Number.isInteger(maxGroups) && maxGroups >= 1 && maxGroups <= 200)) {
    return toast("Maximum groups must be a whole number from 1 to 200, or left blank");
  }
  if (compTab === "group" && (!Number.isInteger(total) || total < 1 || total > 50)) {
    return toast("Enter the maximum team members (1 to 50)");
  }

  const seen = new Set();
  const names = lines.filter(n => {
    const key = n.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const added = [], skipped = [];
  for (const name of names) {
    if (dupe(name, null)) { skipped.push(name); continue; }
    try {
      await api("POST", "/api/competitions", { name, type: compTab, category: compCat, totalMembers: total, maxGroups: compTab === "group" ? maxGroups : null });
      added.push(name);
    } catch (err) {
      skipped.push(name);
    }
  }

  $("newComps").value = skipped.join("\n");
  const dupCount = lines.length - names.length;
  let msg = added.length
    ? `Added ${added.length} competition${added.length === 1 ? "" : "s"}`
    : "No competitions added";
  if (skipped.length) msg += `. Skipped ${skipped.length} (already exists or failed)`;
  if (dupCount) msg += `. Ignored ${dupCount} repeated name${dupCount === 1 ? "" : "s"}`;
  toast(msg);

  await refresh();
});

$("classList").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-cact]");
  if (!b) return;
  const act = b.dataset.cact, id = b.dataset.id, year = b.dataset.year;
  const cls = classes.find(c => c.id === id);

  // Any action other than the matching confirm cancels a pending remove.
  if (act !== "delcls") pendingClassDel = null;
  if (act !== "delyear") pendingYearDel = null;

  if (act === "edit") { editingClassId = id; renderClasses(); $("clsEditName")?.focus(); return; }
  if (act === "cancel") { editingClassId = null; renderClasses(); return; }

  if (act === "show") { showClassId = showClassId === id ? null : id; renderClasses(); return; }
  if (act === "teamcancel") { showClassId = null; renderClasses(); return; }
  if (act === "teamsave") {
    const teams = [...document.querySelectorAll(".teamTick:checked")].map(i => Number(i.value));
    try {
      await api("PATCH", "/api/classes/" + id, { name: cls.name, years: cls.years, teams });
      showClassId = null;
      toast("Class visibility saved");
      await refresh();
    } catch (err) { toast(err.message); }
    renderClasses();
    return;
  }

  if (act === "save") {
    const name = $("clsEditName").value.trim();
    const years = parseYears($("clsEditYears").value);
    if (!name) return toast("Class name cannot be empty");
    if (!years.length) return toast("Enter at least one year");
    if (classTaken(name, id)) return toast("That class already exists");
    try {
      await api("PATCH", "/api/classes/" + id, { name, years });
      editingClassId = null;
      toast("Class updated");
      await refresh();
    } catch (err) { toast(err.message); }
    renderClasses();
    return;
  }

  // Remove a whole class (two taps: Remove, then Confirm remove).
  if (act === "delcls") {
    if (pendingClassDel !== id) { pendingClassDel = id; renderClasses(); return; }
    try {
      await api("DELETE", "/api/classes/" + id);
      pendingClassDel = null;
      if (editingClassId === id) editingClassId = null;
      toast(`Removed ${cls ? cls.name : "class"}`);
      await refresh();
    } catch (err) { toast(err.message); }
    renderClasses();
    return;
  }

  // Remove one year from a class (two taps: Remove, then Confirm).
  if (act === "delyear") {
    const confirming = pendingYearDel && pendingYearDel.id === id && pendingYearDel.year === year;
    if (!confirming) { pendingYearDel = { id, year }; renderClasses(); return; }
    if (!cls) return;
    const years = cls.years.filter(y => y !== year);
    if (!years.length) return toast("A class needs at least one year. Remove the class instead.");
    try {
      await api("PATCH", "/api/classes/" + id, { name: cls.name, years });
      pendingYearDel = null;
      toast(`Removed year ${year}`);
      await refresh();
    } catch (err) { toast(err.message); }
    renderClasses();
  }
});

$("addClass").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("newClassName").value.trim();
  const years = parseYears($("newClassYears").value);
  if (!name) return;
  if (!years.length) return toast("Enter at least one year");
  if (classTaken(name, null)) return toast("That class already exists");
  try {
    await api("POST", "/api/classes", { name, years });
    $("newClassName").value = "";
    $("newClassYears").value = "";
    toast("Class added");
    await refresh();
  } catch (err) { toast(err.message); }
});

// "Edit participants": All Teams ticks or clears every team; team ticks change the draft until saved.
$("controls").addEventListener("change", (e) => {
  if (e.target.id === "editAll") {
    editDraft = e.target.checked ? [...TEAM_NUMBERS] : [];
  } else if (e.target.classList.contains("editTick")) {
    editDraft = [...document.querySelectorAll(".editTick:checked")].map(i => Number(i.value));
  } else {
    return;
  }
  renderControls();
});

$("controls").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-ctl]");
  if (!b) return;
  const act = b.dataset.ctl;
  if (act !== "reset") pendingReset = false;
  try {
    if (act === "regstop") await api("PATCH", "/api/admin/settings", { category: b.dataset.cat, open: false });
    if (act === "regcontinue") await api("PATCH", "/api/admin/settings", { category: b.dataset.cat, open: true });
    if (act === "maxsave") {
      const raw = $("maxGroupsInput").value.trim();
      await api("PATCH", "/api/admin/settings", { maxGroupsPerTeam: raw === "" ? null : Number(raw) });
      toast(raw === "" ? "No limit set" : `Each team: up to ${raw} group items`);
    }
    if (act === "editsave") {
      await api("PATCH", "/api/admin/settings", { editTeams: editDraft ?? settings.editTeams });
      editDraft = null;
      toast("Edit access saved");
    }
    if (act === "reset") {
      if (!pendingReset) { pendingReset = true; renderControls(); return; }
      const r = await api("POST", "/api/admin/reset");
      pendingReset = false;
      toast(`Removed ${r.removed} registrations`);
    }
    await refresh();
  } catch (err) { toast(err.message); }
  renderControls();
});

$("teamTable").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-tact]");
  if (!b) return;
  const act = b.dataset.tact, n = Number(b.dataset.id);
  if (act === "edit") { editingTeam = n; renderTeams(); return; }
  if (act === "cancel") { editingTeam = null; renderTeams(); return; }
  if (act === "save") {
    const username = $("tUser").value.trim(), password = $("tPass").value, name = $("tName").value.trim();
    if (name.length > 40) return toast("Team name: 40 characters at most");
    if (!/^[A-Za-z0-9_]{3,}$/.test(username)) return toast("Username: letters, numbers or _ (min 3)");
    if (password && password.length < 4) return toast("Password must be at least 4 characters");
    if (teamCreds.some(t => t.username === username && t.team !== n)) return toast("That username is already used");
    try {
      await api("PATCH", "/api/teams/" + n, { username, password, name });
      editingTeam = null;
      toast(teamName(n) + " updated");
      await refresh();
    } catch (err) { toast(err.message); }
    renderTeams();
  }
});

$("teamSel").addEventListener("change", () => { adminTeam = $("teamSel").value; renderAdminRegs(); });

$("adminOut").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-dl]");
  if (!b) return;
  const [cat, kind] = b.dataset.dl.split("|");
  const fmt = document.querySelector(`select[data-fmt-for="${b.dataset.dl}"]`).value;
  const isInd = kind === "ind";
  const rows = isInd ? indRows(cat) : grpRows(cat);
  const scopeName = isAllTeams() ? "All Teams" : teamName(Number(adminTeam));
  const base = `${scopeName} - ${CAT_LABEL[cat]} - ${isInd ? "Individual" : "Group"} Registrations`;
  if (fmt === "pdf") return downloadPdf(base, rows, base + ".pdf");
  const csv = "\uFEFF" + rows.map(r => r.map(csvCell).join(",")).join("\r\n");
  saveBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), base + ".csv");
});

// Saves a file to the device and confirms.
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("File saved");
}

// PDF: a landscape table with the same columns as the CSV (jsPDF and its autoTable plugin, loaded in admin-panel.html).
function downloadPdf(title, rows, filename) {
  if (!window.jspdf || !window.jspdf.jsPDF) return toast("PDF needs an internet connection. Please try again.");
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "landscape" });
  doc.setFontSize(14);
  doc.text(title, 14, 16);
  doc.autoTable({
    head: [rows[0]],
    body: rows.slice(1),
    startY: 22,
    styles: { fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: [147, 0, 141] },
  });
  doc.save(filename);
  toast("File saved");
}

/* ----- Start ----- */
if (session) {
  showView("comps");
  startPolling(refresh);
}
