const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { MongoClient } = require("mongodb");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const { MONGODB_URI, DB_NAME = "fine_arts", JWT_SECRET, ADMIN_PASSWORD, PORT = 3000 } = process.env;
if (!MONGODB_URI || !JWT_SECRET || !ADMIN_PASSWORD) {
  console.error("Missing MONGODB_URI, JWT_SECRET or ADMIN_PASSWORD. See .env.example.");
  process.exit(1);
}

const MAX_IND = 4;
const MAX_ATH = 3; // at most this many Athletics items per participant
const SETTINGS_ID = "app";
const DEFAULT_COMPS = [
  { type: "individual", category: "games", name: "Essay Writing", order: 1 },
  { type: "individual", category: "games", name: "Poetry Writing", order: 2 },
  { type: "individual", category: "games", name: "Painting", order: 3 },
  { type: "individual", category: "games", name: "Short Story Writing", order: 4 },
  { type: "individual", category: "games", name: "Cartoon Writing", order: 5 },
  { type: "group", category: "games", name: "Mappillappattu", order: 1 },
];
// Classes and their years, in the order shown to users (Group 1 to Group 4).
const DEFAULT_CLASSES = [
  { name: "B.A. Sociology", years: ["1st", "2nd", "3rd"] },
  { name: "Bcom CA", years: ["1st", "2nd", "3rd"] },
  { name: "B.Sc. AI", years: ["1st", "2nd"] },
  { name: "BSW", years: ["1st"] },
  { name: "B.A. English", years: ["1st", "2nd", "3rd"] },
  { name: "M.A. English", years: ["2nd"] },
  { name: "B.Sc. CS", years: ["1st", "2nd", "3rd"] },
  { name: "Bcom Finance", years: ["1st", "2nd", "3rd"] },
  { name: "M.Com", years: ["2nd"] },
  { name: "Bcom Taxation", years: ["1st", "2nd", "3rd"] },
  { name: "B.Sc. Microbiology", years: ["1st", "2nd", "3rd"] },
  { name: "B.Sc. Physics", years: ["2nd", "3rd"] },
  { name: "B.A. Economics", years: ["1st", "2nd", "3rd"] },
  { name: "B.Sc. Chemistry", years: ["1st", "2nd"] },
  { name: "M.Sc. Chemistry", years: ["1st", "2nd"] },
  { name: "B.Sc. Psychology", years: ["1st", "2nd", "3rd"] },
  { name: "M.Sc. Psychology", years: ["1st", "2nd"] },
  { name: "BBA", years: ["1st", "2nd", "3rd"] },
  { name: "BCA", years: ["1st", "2nd", "3rd"] },
];
// Usernames are not secret. Passwords come from TEAMn_PASSWORD env vars, or are set in the admin Teams page.
const DEFAULT_TEAMS = [
  { team: 1, username: "artcrew_01" },
  { team: 2, username: "stagevibe_02" },
  { team: 3, username: "rhythm_03" },
  { team: 4, username: "canvas_04" },
];
const ALL_TEAMS = DEFAULT_TEAMS.map(t => t.team);
const CATEGORIES = ["games", "athletics"];

let db;
const newId = () => crypto.randomUUID();
const clean = (v) => String(v ?? "").trim();
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const samePassword = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const strip = ({ _id, passwordHash, ...rest }) => ({ id: _id, ...rest });

function signIn(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "12h" });
}

// requireAuth() = any signed-in user; requireAuth("admin") or requireAuth("team") = that role only.
function requireAuth(role) {
  return (req, res, next) => {
    const h = req.headers.authorization || "";
    try {
      req.user = jwt.verify(h.startsWith("Bearer ") ? h.slice(7) : "", JWT_SECRET);
    } catch {
      return res.status(401).json({ error: "Please sign in again." });
    }
    if (role && req.user.role !== role) return res.status(403).json({ error: "Not allowed." });
    next();
  };
}

// Returns the validated competition names, [] if none were chosen, or null if any name is unknown.
async function pickComps(list, type) {
  const names = [...new Set((Array.isArray(list) ? list : []).map(clean).filter(Boolean))];
  const valid = new Set((await db.collection("competitions").find({ type }).toArray()).map(c => c.name));
  return names.every(n => valid.has(n)) ? names : null;
}

async function nameTaken(name, type, exceptId) {
  const all = await db.collection("competitions").find({ type }).toArray();
  return all.some(c => c._id !== exceptId && c.name.toLowerCase() === name.toLowerCase());
}

// Returns the team numbers as a unique array of known teams, or null if the input is not valid.
function cleanTeams(v) {
  if (!Array.isArray(v)) return null;
  const list = [...new Set(v.map(Number))];
  return list.every(n => ALL_TEAMS.includes(n)) ? list : null;
}

// Most team members (not counting the leader) a group competition allows (1 to 50), or null if invalid.
const parseTotal = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 50 ? n : null; };

// Maximum groups allowed for a group competition (1 to 200). Blank means no limit (null). Invalid returns undefined.
const parseMax = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 200 ? n : undefined;
};

// Most group items one team may register for in total (across all group games). exceptId is the group being edited.
async function checkTeamGroupLimit(team, newItems, exceptId, max) {
  if (!max) return null;
  const others = await db.collection("groups").find({ team, _id: { $ne: exceptId } }).toArray();
  const used = others.reduce((n, g) => n + g.comps.length, 0);
  return used + newItems > max ? `Your team can register for at most ${max} group items (${used} already chosen).` : null;
}

// Group competitions with no maximum set can be registered by a team only once.
// Those with a maximum can be taken by the same team again, up to that maximum (capacity is still checked).
async function oncePerTeamNames(names) {
  const limited = await db.collection("competitions")
    .find({ type: "group", name: { $in: names }, maxGroups: { $exists: true, $ne: null } }).toArray();
  const limitedNames = new Set(limited.map(c => c.name));
  return names.filter(n => !limitedNames.has(n));
}

// Checks that none of the chosen group competitions is already full. exceptId is this group (when editing).
async function checkGroupCapacity(comps, exceptId) {
  const limited = await db.collection("competitions")
    .find({ type: "group", name: { $in: comps }, maxGroups: { $exists: true, $ne: null } }).toArray();
  for (const c of limited) {
    const count = await db.collection("groups").countDocuments({ comps: c.name, _id: { $ne: exceptId } });
    if (count >= c.maxGroups) return `${c.name} is full (${c.maxGroups} groups allowed).`;
  }
  return null;
}

// Checks the group's size against every chosen group competition that has a total set.
// memberCount is the number of members other than the leader. Returns an error message or null.
async function checkGroupSize(comps, memberCount) {
  if (memberCount < 1) return "Add at least one team member.";
  const sized = await db.collection("competitions")
    .find({ type: "group", name: { $in: comps }, totalMembers: { $exists: true, $ne: null } }).toArray();
  const wrong = sized.find(c => memberCount > c.totalMembers);
  return wrong ? `${wrong.name} allows at most ${wrong.totalMembers} team members.` : null;
}

// A class without a team list (older records) is shown to every team.
const visibleTo = (team) => (c) => !c.teams || c.teams.includes(team);

async function classNameTaken(name, exceptId) {
  const all = await db.collection("classes").find({}).toArray();
  return all.some(c => c._id !== exceptId && c.name.toLowerCase() === name.toLowerCase());
}

// Accepts an array or a comma-separated string. Returns unique, non-empty years.
function cleanYears(v) {
  const list = Array.isArray(v) ? v : String(v ?? "").split(",");
  return [...new Set(list.map(clean).filter(Boolean))];
}

// Returns { cls, year } only if the class exists and the year is one of its years, otherwise null.
async function pickClass(cls, year, team) {
  const name = clean(cls), y = clean(year);
  if (!name || !y) return null;
  const doc = await db.collection("classes").findOne({ name, years: y });
  return doc && visibleTo(team)(doc) ? { cls: name, year: y } : null;
}

// Registration is stopped per category (closedCats). Editing is allowed per team (editTeams).
// Older settings where everything was stopped or editing was on are read as the new equivalent.
async function getSettings() {
  const doc = await db.collection("settings").findOne({ _id: SETTINGS_ID });
  const closedCats = doc?.closedCats ?? (doc?.registrationOpen === false ? CATEGORIES : []);
  const editTeams = doc?.editTeams ?? (doc?.editingEnabled ? ALL_TEAMS : []);
  const maxGroupsPerTeam = doc?.maxGroupsPerTeam ?? null;
  return { closedCats, editTeams, maxGroupsPerTeam };
}

const openMap = (s) => Object.fromEntries(CATEGORIES.map(c => [c, !s.closedCats.includes(c)]));

// Categories that are stopped among the chosen competitions of one type.
async function stoppedCategories(type, names, closedCats) {
  const found = await db.collection("competitions").find({ type, name: { $in: names } }).toArray();
  const cats = new Set(found.map(c => c.category === "athletics" ? "athletics" : "games"));
  return CATEGORIES.filter(c => cats.has(c) && closedCats.includes(c));
}

const stoppedMessage = (cats) =>
  `Registration is stopped by the admin for: ${cats.map(c => c[0].toUpperCase() + c.slice(1)).join(", ")}.`;

// One competition per registration. A participant is identified by name, class and year within a team:
// across all their registrations they can take up to MAX_IND items, of which at most MAX_ATH are Athletics.
async function checkIndividual(body, team, exceptId = null) {
  const name = clean(body.name);
  if (!name) return { error: "Name is required." };
  const picked = await pickClass(body.cls, body.year, team);
  if (!picked) return { error: "Choose a valid class and year." };
  const comps = await pickComps(body.comps, "individual");
  if (!comps) return { error: "Choose valid competitions." };
  if (comps.length !== 1) return { error: "Choose one competition for each registration." };

  const athNames = new Set((await db.collection("competitions").find({ type: "individual", category: "athletics" }).toArray()).map(c => c.name));
  const others = (await db.collection("individuals")
    .find({ team, cls: picked.cls, year: picked.year, _id: { $ne: exceptId } }).toArray())
    .filter(p => p.name.toLowerCase() === name.toLowerCase());
  const items = others.reduce((n, p) => n + p.comps.length, 0);
  const ath = others.reduce((n, p) => n + p.comps.filter(c => athNames.has(c)).length, 0);
  if (items + 1 > MAX_IND) return { error: `This participant already has ${items} items (maximum ${MAX_IND}).` };
  if (ath + (athNames.has(comps[0]) ? 1 : 0) > MAX_ATH) return { error: `This participant already has ${ath} Athletics items (maximum ${MAX_ATH}).` };
  return { value: { name, cls: picked.cls, year: picked.year, comps } };
}

const app = express();
app.use(express.json({ limit: "100kb" }));
app.use((req, _res, next) => { req.body ??= {}; next(); });
app.use(express.static(path.join(__dirname, "public")));

/* ----- Auth ----- */
app.post("/api/login", wrap(async (req, res) => {
  const username = clean(req.body.username);
  const password = String(req.body.password ?? "");
  if (!username) {
    if (samePassword(password, ADMIN_PASSWORD)) return res.json({ token: signIn({ role: "admin" }), role: "admin" });
    return bad(res, "Enter your username.");
  }
  const acct = await db.collection("teams").findOne({ username });
  if (!acct || !(await bcrypt.compare(password, acct.passwordHash))) return bad(res, "Invalid username or password.", 401);
  res.json({
    token: signIn({ role: "team", team: acct.team, username }),
    role: "team", team: acct.team, username,
  });
}));

/* ----- Shared state (teams only see their own registrations) ----- */
app.get("/api/state", requireAuth(), wrap(async (req, res) => {
  const isAdmin = req.user.role === "admin";
  const scope = isAdmin ? {} : { team: req.user.team };
  const [comps, classes, inds, grps, teams, s] = await Promise.all([
    db.collection("competitions").find({}).toArray(),
    db.collection("classes").find({}).sort({ order: 1 }).toArray(),
    db.collection("individuals").find(scope).sort({ createdAt: 1 }).toArray(),
    db.collection("groups").find(scope).sort({ createdAt: 1 }).toArray(),
    db.collection("teams").find({}).sort({ team: 1 }).toArray(),
    getSettings(),
  ]);
  // How many groups each group item has (all teams together). Used to show "full" and the fill level.
  const allGroups = await db.collection("groups").find({}, { projection: { comps: 1 } }).toArray();
  const groupCounts = {};
  allGroups.forEach(g => g.comps.forEach(n => { groupCounts[n] = (groupCounts[n] || 0) + 1; }));

  const toClient = (c) => { const out = strip(c); if (!isAdmin) delete out.teams; return out; };
  res.json({
    comps: comps.map(strip),
    classes: (isAdmin ? classes : classes.filter(visibleTo(req.user.team))).map(toClient),
    inds: inds.map(strip),
    grps: grps.map(strip),
    teams: isAdmin ? teams.map(t => ({ team: t.team, username: t.username, displayName: t.displayName || "" })) : [],
    groupCounts,
    teamNames: Object.fromEntries(teams.map(t => [t.team, t.displayName || `Team ${String(t.team).padStart(2, "0")}`])),
    settings: isAdmin
      ? { registrationOpen: openMap(s), editTeams: s.editTeams, maxGroupsPerTeam: s.maxGroupsPerTeam }
      : { registrationOpen: openMap(s), editingEnabled: s.editTeams.includes(req.user.team), maxGroupsPerTeam: s.maxGroupsPerTeam },
  });
}));

/* ----- Team: registrations ----- */
app.post("/api/individuals", requireAuth("team"), wrap(async (req, res) => {
  const s = await getSettings();
  const r = await checkIndividual(req.body, req.user.team);
  if (r.error) return bad(res, r.error);
  const stopped = await stoppedCategories("individual", r.value.comps, s.closedCats);
  if (stopped.length) return bad(res, stoppedMessage(stopped), 403);
  await db.collection("individuals").insertOne({ _id: newId(), team: req.user.team, ...r.value, createdAt: Date.now() });
  res.status(201).json({ ok: true });
}));

app.patch("/api/individuals/:id", requireAuth("team"), wrap(async (req, res) => {
  const col = db.collection("individuals");
  const doc = await col.findOne({ _id: req.params.id, team: req.user.team });
  if (!doc) return bad(res, "Participant not found.", 404);
  if (!(await getSettings()).editTeams.includes(req.user.team)) return bad(res, "Editing is turned off by the admin.", 403);
  const r = await checkIndividual(req.body, req.user.team, doc._id);
  if (r.error) return bad(res, r.error);
  await col.updateOne({ _id: doc._id }, { $set: r.value });
  res.json({ ok: true });
}));

app.post("/api/groups", requireAuth("team"), wrap(async (req, res) => {
  const leader = clean(req.body.leader);
  const leaderClass = await pickClass(req.body.leaderCls, req.body.leaderYear, req.user.team);
  if (!leader || !leaderClass) return bad(res, "Team leader name, class and year are required.");

  const rows = (Array.isArray(req.body.members) ? req.body.members : [])
    .filter(m => clean(m?.name) || clean(m?.cls) || clean(m?.year));
  if (rows.length > 50) return bad(res, "Too many members.");
  const members = [];
  for (const m of rows) {
    const name = clean(m?.name);
    const pc = await pickClass(m?.cls, m?.year, req.user.team);
    if (!name || !pc) return bad(res, "Each member needs a name, class and year.");
    members.push({ name, cls: pc.cls, year: pc.year });
  }

  const comps = await pickComps(req.body.comps, "group");
  if (!comps) return bad(res, "Choose valid group competitions.");
  if (comps.length !== 1) return bad(res, "Choose one group competition for each registration.");
  const sizeErr = await checkGroupSize(comps, members.length);
  if (sizeErr) return bad(res, sizeErr);
  const teamLimitErr = await checkTeamGroupLimit(req.user.team, comps.length, null, (await getSettings()).maxGroupsPerTeam);
  if (teamLimitErr) return bad(res, teamLimitErr);
  const fullErr = await checkGroupCapacity(comps, null);
  if (fullErr) return bad(res, fullErr);
  const stopped = await stoppedCategories("group", comps, (await getSettings()).closedCats);
  if (stopped.length) return bad(res, stoppedMessage(stopped), 403);

  // A group competition with no maximum: the team may register it only once.
  const onceNames = await oncePerTeamNames(comps);
  const existing = onceNames.length
    ? await db.collection("groups").find({ team: req.user.team, comps: { $in: onceNames } }).toArray()
    : [];
  if (existing.length) {
    const already = onceNames.filter(c => existing.some(g => g.comps.includes(c)));
    return bad(res, `Your team is already registered for: ${already.join(", ")}.`, 409);
  }

  await db.collection("groups").insertOne({
    _id: newId(), team: req.user.team,
    leader, leaderCls: leaderClass.cls, leaderYear: leaderClass.year,
    members, comps, createdAt: Date.now(),
  });
  res.status(201).json({ ok: true });
}));

// Editing a group changes the leader's name, class and year, each member's name, class and year, and the group competitions.
// Team members can be added, edited or removed (at least one must remain).
app.patch("/api/groups/:id", requireAuth("team"), wrap(async (req, res) => {
  const col = db.collection("groups");
  const doc = await col.findOne({ _id: req.params.id, team: req.user.team });
  if (!doc) return bad(res, "Group not found.", 404);
  if (!(await getSettings()).editTeams.includes(req.user.team)) return bad(res, "Editing is turned off by the admin.", 403);

  const leader = clean(req.body.leader);
  const leaderClass = await pickClass(req.body.leaderCls, req.body.leaderYear, req.user.team);
  if (!leader || !leaderClass) return bad(res, "Team leader name, class and year are required.");

  // The list sent back is the complete member list: members left out are removed, edited ones are updated, new ones are added.
  const edits = Array.isArray(req.body.members) ? req.body.members : [];
  if (edits.length > 50) return bad(res, "Too many members.");
  const members = [];
  for (let i = 0; i < edits.length; i++) {
    const name = clean(edits[i]?.name);
    const pc = await pickClass(edits[i]?.cls, edits[i]?.year, req.user.team);
    if (!name || !pc) return bad(res, "Each member needs a name, class and year.");
    members.push({ name, cls: pc.cls, year: pc.year });
  }

  // Competitions: if sent, the list replaces the group's competitions. Each must be a valid group competition,
  // and the team must not already be registered for it in another group.
  let comps = doc.comps;
  if (Array.isArray(req.body.comps)) {
    const picked = await pickComps(req.body.comps, "group");
    if (!picked) return bad(res, "Choose valid group competitions.");
    if (picked.length !== 1) return bad(res, "Choose one group competition for each registration.");
    const onceNames = await oncePerTeamNames(picked);
    const others = onceNames.length
      ? await db.collection("groups").find({ team: req.user.team, _id: { $ne: doc._id }, comps: { $in: onceNames } }).toArray()
      : [];
    if (others.length) {
      const already = onceNames.filter(c => others.some(g => g.comps.includes(c)));
      return bad(res, `Your team is already registered for: ${already.join(", ")}.`, 409);
    }
    comps = picked;
  }

  const sizeErr = await checkGroupSize(comps, members.length);
  if (sizeErr) return bad(res, sizeErr);
  const teamLimitErr = await checkTeamGroupLimit(req.user.team, comps.length, doc._id, (await getSettings()).maxGroupsPerTeam);
  if (teamLimitErr) return bad(res, teamLimitErr);
  const fullErr = await checkGroupCapacity(comps, doc._id);
  if (fullErr) return bad(res, fullErr);
  await col.updateOne({ _id: doc._id }, {
    $set: { leader, leaderCls: leaderClass.cls, leaderYear: leaderClass.year, members, comps },
  });
  res.json({ ok: true });
}));

// Removing a registration is allowed only while the admin has editing turned on for the team, and only for the team's own entries.
app.delete("/api/individuals/:id", requireAuth("team"), wrap(async (req, res) => {
  if (!(await getSettings()).editTeams.includes(req.user.team)) return bad(res, "Editing is turned off by the admin.", 403);
  const r = await db.collection("individuals").deleteOne({ _id: req.params.id, team: req.user.team });
  if (!r.deletedCount) return bad(res, "Participant not found.", 404);
  res.json({ ok: true });
}));

app.delete("/api/groups/:id", requireAuth("team"), wrap(async (req, res) => {
  if (!(await getSettings()).editTeams.includes(req.user.team)) return bad(res, "Editing is turned off by the admin.", 403);
  const r = await db.collection("groups").deleteOne({ _id: req.params.id, team: req.user.team });
  if (!r.deletedCount) return bad(res, "Group not found.", 404);
  res.json({ ok: true });
}));

/* ----- Admin: controls ----- */
app.patch("/api/admin/settings", requireAuth("admin"), wrap(async (req, res) => {
  const cur = await getSettings();
  const $set = {};
  // Stop or continue registration for one category: { category: "games", open: false }
  if (req.body.category !== undefined) {
    const cat = req.body.category;
    if (!CATEGORIES.includes(cat) || typeof req.body.open !== "boolean") return bad(res, "Choose a category and open or stop.");
    const closed = new Set(cur.closedCats);
    if (req.body.open) closed.delete(cat); else closed.add(cat);
    $set.closedCats = [...closed];
  }
  // Teams allowed to edit or remove their registrations: { editTeams: [1, 3] }
  if (req.body.editTeams !== undefined) {
    const teams = cleanTeams(req.body.editTeams);
    if (!teams) return bad(res, "Choose valid teams.");
    $set.editTeams = teams;
  }
  // Most group items one team may register for (across all group games): 1 to 50, or blank for no limit.
  if (req.body.maxGroupsPerTeam !== undefined) {
    const v = req.body.maxGroupsPerTeam;
    if (v === null || v === "") {
      $set.maxGroupsPerTeam = null;
    } else {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 50) return bad(res, "Enter a whole number from 1 to 50, or leave blank for no limit.");
      $set.maxGroupsPerTeam = n;
    }
  }
  if (!Object.keys($set).length) return bad(res, "Nothing to change.");
  await db.collection("settings").updateOne({ _id: SETTINGS_ID }, { $set }, { upsert: true });
  res.json({ ok: true });
}));

app.post("/api/admin/reset", requireAuth("admin"), wrap(async (req, res) => {
  const [i, g] = await Promise.all([
    db.collection("individuals").deleteMany({}),
    db.collection("groups").deleteMany({}),
  ]);
  res.json({ ok: true, removed: i.deletedCount + g.deletedCount });
}));

/* ----- Admin: competitions ----- */
app.post("/api/competitions", requireAuth("admin"), wrap(async (req, res) => {
  const name = clean(req.body.name);
  const type = req.body.type === "group" ? "group" : "individual";
  const category = req.body.category === "athletics" ? "athletics" : "games";
  if (!name) return bad(res, "Name is required.");
  if (await nameTaken(name, type, null)) return bad(res, "That competition already exists.", 409);
  const totalMembers = type === "group" ? parseTotal(req.body.totalMembers) : null;
  if (type === "group" && !totalMembers) return bad(res, "Enter the maximum team members (1 to 50).");
  const maxGroups = type === "group" ? parseMax(req.body.maxGroups) : null;
  if (maxGroups === undefined) return bad(res, "Maximum groups must be a whole number from 1 to 200, or left blank.");
  const order = (await db.collection("competitions").countDocuments({ type, category })) + 1;
  await db.collection("competitions").insertOne({ _id: newId(), name, type, category, totalMembers, maxGroups, order, createdAt: Date.now() });
  res.status(201).json({ ok: true });
}));

app.patch("/api/competitions/:id", requireAuth("admin"), wrap(async (req, res) => {
  const comps = db.collection("competitions");
  const doc = await comps.findOne({ _id: req.params.id });
  if (!doc) return bad(res, "Competition not found.", 404);
  const name = clean(req.body.name);
  if (!name) return bad(res, "Name cannot be empty.");
  if (await nameTaken(name, doc.type, doc._id)) return bad(res, "That competition already exists.", 409);
  const $set = { name };
  if (doc.type === "group") {
    const totalMembers = parseTotal(req.body.totalMembers);
    if (!totalMembers) return bad(res, "Enter the maximum team members (1 to 50).");
    $set.totalMembers = totalMembers;
    const maxGroups = parseMax(req.body.maxGroups);
    if (maxGroups === undefined) return bad(res, "Maximum groups must be a whole number from 1 to 200, or left blank.");
    $set.maxGroups = maxGroups;
  }
  await comps.updateOne({ _id: doc._id }, { $set });
  res.json({ ok: true });
}));

app.delete("/api/competitions/:id", requireAuth("admin"), wrap(async (req, res) => {
  await db.collection("competitions").deleteOne({ _id: req.params.id });
  res.json({ ok: true });
}));

/* ----- Admin: classes and years ----- */
app.post("/api/classes", requireAuth("admin"), wrap(async (req, res) => {
  const name = clean(req.body.name), years = cleanYears(req.body.years);
  if (!name) return bad(res, "Class name is required.");
  if (!years.length) return bad(res, "Add at least one year.");
  if (await classNameTaken(name, null)) return bad(res, "That class already exists.", 409);
  const teams = req.body.teams === undefined ? ALL_TEAMS : cleanTeams(req.body.teams);
  if (!teams) return bad(res, "Choose valid teams.");
  const order = (await db.collection("classes").countDocuments({})) + 1;
  await db.collection("classes").insertOne({ _id: newId(), name, years, teams, order, createdAt: Date.now() });
  res.status(201).json({ ok: true });
}));

app.patch("/api/classes/:id", requireAuth("admin"), wrap(async (req, res) => {
  const col = db.collection("classes");
  const doc = await col.findOne({ _id: req.params.id });
  if (!doc) return bad(res, "Class not found.", 404);
  const name = clean(req.body.name), years = cleanYears(req.body.years);
  if (!name) return bad(res, "Class name cannot be empty.");
  if (!years.length) return bad(res, "Add at least one year.");
  if (await classNameTaken(name, doc._id)) return bad(res, "That class already exists.", 409);
  const $set = { name, years };
  if (req.body.teams !== undefined) {
    const teams = cleanTeams(req.body.teams);
    if (!teams) return bad(res, "Choose valid teams.");
    $set.teams = teams;
  }
  await col.updateOne({ _id: doc._id }, { $set });
  res.json({ ok: true });
}));

app.delete("/api/classes/:id", requireAuth("admin"), wrap(async (req, res) => {
  const r = await db.collection("classes").deleteOne({ _id: req.params.id });
  if (!r.deletedCount) return bad(res, "Class not found.", 404);
  res.json({ ok: true });
}));

/* ----- Admin: team logins ----- */
app.patch("/api/teams/:n", requireAuth("admin"), wrap(async (req, res) => {
  const n = Number(req.params.n);
  if (!DEFAULT_TEAMS.some(t => t.team === n)) return bad(res, "Team not found.", 404);
  const username = clean(req.body.username);
  const password = String(req.body.password ?? "");
  if (!/^[A-Za-z0-9_]{3,}$/.test(username)) return bad(res, "Username: letters, numbers or _ (min 3)");
  if (password && password.length < 4) return bad(res, "Password must be at least 4 characters");

  const teams = db.collection("teams");
  const existing = await teams.findOne({ _id: `team${n}` });
  if (!existing && !password) return bad(res, "Set a password for this team.");

  const update = { team: n, username };
  // Optional display name. Blank clears it (the team shows as "Team 0n" again). Angle brackets, quotes and & are removed.
  if (req.body.name !== undefined) {
    update.displayName = clean(req.body.name).replace(/[<>"'`&]/g, "").slice(0, 40) || null;
  }
  if (password) update.passwordHash = await bcrypt.hash(password, 12);
  try {
    await teams.updateOne({ _id: `team${n}` }, { $set: update }, { upsert: true });
  } catch (err) {
    if (err.code === 11000) return bad(res, "That username is already used.", 409);
    throw err;
  }
  res.json({ ok: true });
}));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Could not save. Please try again." });
});

/* ----- Startup: connect, seed missing defaults, listen ----- */
async function seed() {
  const comps = db.collection("competitions");
  // Competitions created before categories existed are shown under Games.
  await comps.updateMany({ category: { $exists: false } }, { $set: { category: "games" } });
  if ((await comps.estimatedDocumentCount()) === 0) {
    await comps.insertMany(DEFAULT_COMPS.map(c => ({ _id: newId(), ...c, createdAt: Date.now() })));
  }
  // Classes are seeded only into an empty database. Existing classes are never changed here.
  const classes = db.collection("classes");
  // Classes created before team visibility existed are shown to every team.
  await classes.updateMany({ teams: { $exists: false } }, { $set: { teams: ALL_TEAMS } });
  if ((await classes.estimatedDocumentCount()) === 0) {
    await classes.insertMany(DEFAULT_CLASSES.map((c, i) => ({ _id: newId(), ...c, teams: ALL_TEAMS, order: i + 1, createdAt: Date.now() })));
  }
  await db.collection("settings").updateOne(
    { _id: SETTINGS_ID },
    { $setOnInsert: { closedCats: [], editTeams: [] } },
    { upsert: true }
  );
  const teams = db.collection("teams");
  await teams.createIndex({ username: 1 }, { unique: true });
  for (const t of DEFAULT_TEAMS) {
    const id = `team${t.team}`;
    if (await teams.findOne({ _id: id })) continue;
    const envPw = process.env[`TEAM${t.team}_PASSWORD`];
    if (!envPw) console.warn(`TEAM${t.team}_PASSWORD not set. Set ${t.username}'s password from the admin Teams page.`);
    const passwordHash = await bcrypt.hash(envPw || crypto.randomBytes(16).toString("hex"), 12);
    await teams.insertOne({ _id: id, team: t.team, username: t.username, passwordHash });
  }
}

(async () => {
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(DB_NAME);
  await seed();
  app.listen(PORT, () => console.log(`Victoria Registration listening on port ${PORT}`));
})().catch((err) => {
  console.error("Startup failed:", err);
  process.exit(1);
});
