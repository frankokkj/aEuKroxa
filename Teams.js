const crypto = require("crypto");

const MAX_TEAM = 3;
const ONLINE_MS = 15000;
const INVITE_MS = 30000;
const PLAYER_TTL_MS = 10 * 60 * 1000;

const players = new Map();
const teams = new Map();

const clean = v =>
  String(v == null ? "" : v)
    .replace(/[\t\r\n]/g, "")
    .trim()
    .slice(0, 120);

const plain = v =>
  clean(v)
    .replace(/<[^>]*>/g, "")
    .replace(/^@/, "")
    .toLowerCase();

const online = p => !!p && Date.now() - p.seen < ONLINE_MS;

function newCode() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 5 }, () => letters[crypto.randomInt(letters.length)]).join("");
  } while (teams.has(code));
  return code;
}

function findTeamOf(id) {
  for (const team of teams.values()) {
    if (team.members.includes(id)) return team;
  }
  return null;
}

function leave(p) {
  const team = teams.get(p.team) || findTeamOf(p.id);
  p.team = null;
  if (!team) return;
  if (team.leader === p.id) {
    team.leader = team.members.find(id => id !== p.id) || null;
  }
  team.members = team.members.filter(id => id !== p.id);
  if (team.members.length < 2) {
    for (const id of team.members) {
      const m = players.get(id);
      if (m) m.team = null;
    }
    teams.delete(team.code);
  }
}

function join(p, code) {
  const team = teams.get(code);
  if (!team) return "Team not found";
  if (p.team === code && team.members.includes(p.id)) return "";
  if (team.members.length >= MAX_TEAM && !team.members.includes(p.id)) return "Team is full";
  leave(p);
  if (!team.members.includes(p.id)) team.members.push(p.id);
  p.team = code;
  if (!team.leader || !team.members.includes(team.leader)) team.leader = team.members[0];
  return "";
}

function act(p, action, value) {
  if (action === "search") {
    const query = plain(value);
    if (!query) return { message: "Enter a player name" };

    const code = clean(value).toUpperCase();
    if (teams.has(code)) {
      if (p.team === code) return { message: "You are already in this team" };
      return { message: join(p, code) || "Joined team " + code };
    }

    const match = [...players.values()].find(
      o => o.id !== p.id && online(o) && plain(o.name) === query
    );
    if (match) return { found: match };
    return { message: "Player not found" };
  }

  if (action === "invite") {
    const other = players.get(value);
    if (!online(other)) return { message: "Player is offline" };
    if (other.id === p.id) return { message: "You cannot invite yourself" };
    const team = teams.get(p.team);
    if (team && team.members.includes(other.id)) return { message: "Already in your team" };
    if (team && team.members.length >= MAX_TEAM) return { message: "Team is full" };
    other.invite = { from: p.id, at: Date.now() };
    return { message: "Invite sent" };
  }

  if (action === "accept") {
    const invite = p.invite;
    p.invite = null;
    if (!invite || Date.now() - invite.at > INVITE_MS) return { message: "Invite expired" };
    const host = players.get(invite.from);
    if (!online(host)) return { message: "Invite expired" };
    let team = teams.get(host.team);
    if (team && !team.members.includes(host.id)) team = null;
    if (!team) {
      const code = newCode();
      team = { code, leader: host.id, members: [host.id], createdAt: Date.now() };
      teams.set(code, team);
      host.team = code;
    }
    const error = join(p, team.code);
    return { message: error || "Joined team" };
  }

  if (action === "decline") {
    p.invite = null;
    return { message: "Invite declined" };
  }

  if (action === "leave") {
    if (!p.team && !findTeamOf(p.id)) return {};
    leave(p);
    return { message: "Left team" };
  }

  if (action === "kick") {
    const team = teams.get(p.team);
    const other = players.get(value);
    if (!team || team.leader !== p.id) return {};
    if (!other || other.id === p.id || other.team !== team.code) return {};
    leave(other);
    return { message: "Player kicked" };
  }

  return {};
}

function cleanupTeamState(now = Date.now()) {
  for (const p of players.values()) {
    if (p.invite && now - p.invite.at > INVITE_MS) p.invite = null;
    if (p.team && now - p.seen > ONLINE_MS) leave(p);
    if (now - p.seen > PLAYER_TTL_MS) players.delete(p.id);
  }
}

function handleTeams(req, res) {
  try {
    const user = req.user;
    if (!user) return res.status(401).type("text/plain").send("not logged in");

    const id = String(user.id ?? user._id ?? "");
    if (!id) return res.status(401).type("text/plain").send("not logged in");

    let p = players.get(id);
    if (!p) {
      p = {
        id,
        name: "",
        skin: "SKIN1",
        color: "COLOR1",
        team: null,
        invite: null,
        seen: 0
      };
      players.set(id, p);
    }
    if (p.team && !teams.has(p.team)) p.team = null;

    const eq = user.equippedCosmetics || user.EquippedCosmetics || {};
    p.seen = Date.now();
    p.name = clean(user.username || user.Username) || "Player";
    p.skin = clean(eq.skin || eq.Skin || "SKIN1");
    p.color = clean(eq.color || eq.Color || "COLOR1");

    const action = clean(req.query && req.query.action);
    const value = clean(req.query && req.query.value);
    const result = act(p, action, value) || {};

    const lines = [["you", p.id]];
    const team = teams.get(p.team);

    if (team) {
      lines.push(["team", team.code, team.leader]);
      for (const memberId of team.members) {
        const m = players.get(memberId);
        if (m) lines.push(["member", m.id, m.name, m.skin, m.color]);
      }
    }

    if (p.invite && Date.now() - p.invite.at < INVITE_MS) {
      const from = players.get(p.invite.from);
      if (from) lines.push(["invite", from.name]);
    }

    if (result.found) lines.push(["found", result.found.id, result.found.name]);
    if (result.message) lines.push(["message", result.message]);

    return res
      .status(200)
      .type("text/plain")
      .send(lines.map(line => line.join("\t")).join("\n"));
  } catch (err) {
    console.error("[TEAMS] error:", err && err.stack ? err.stack : err);
    return res.status(200).type("text/plain").send("message\tTeam error");
  }
}

function mountTeamRoutes(app) {
  app.all(["/teams", "/teams/"], handleTeams);
}

setInterval(() => cleanupTeamState(), 5000).unref();

module.exports = {
  mountTeamRoutes,
  handleTeams,
  cleanupTeamState
};
