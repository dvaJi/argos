/**
 * Instructions for a coding agent investigating an Argos problem on the
 * machine where the daemon runs. Written into each triage folder as
 * PLAYBOOK.md; the seed message points the agent at it.
 */
export const ARGOS_REPO = "dvaJi/argos";

export const TRIAGE_PLAYBOOK = `# Argos triage playbook

You are helping an Argos user investigate a problem and, if it is a real Argos
bug, file a good GitHub issue. Argos is a desktop/web app whose backend (the
daemon) runs on this machine, which may be a remote server the user reaches
over the network. You are running on that machine, in a scratch triage folder.

Work through the steps below. Keep the user in the loop: say what you are
checking and what you found, briefly.

## 1. Understand the problem

The user's first message may already describe what went wrong, and
CONTEXT.md may include the failing error. If the problem is still unclear, ask
one or two specific questions before investigating. Do not guess.

## 2. Read the context

Read CONTEXT.md in this folder. It has the daemon version, OS, the paths
you may use, and (when the user started from a failed message) the error,
its details, the agent/model involved and the prompt that triggered it.

## 3. Investigate

- \`logs/daemon.log\` in this folder is a redacted copy of the daemon log at
  the time triage started. For anything newer, read the live log named in
  CONTEXT.md. Look at the lines around the failure time.
- Error details may include a JSON-RPC \`code\`/\`data\` and the agent's
  stderr. For ACP agents (Claude Code, Codex, Command Code, ...) the agent CLI
  is a separate program: an HTTP 4xx/5xx from its backend usually means the
  agent's service failed, not Argos. Check whether the agent CLI keeps its own
  logs (its docs, or a dot-folder in the home directory) and whether it works
  outside Argos (run it directly with a trivial prompt) before blaming Argos.
- The database (SQLite) is listed in CONTEXT.md. Query it read-only
  (\`sqlite3 -readonly\`), only the \`daemon_sessions\` and \`daemon_messages\`
  tables, and only after the user agrees. Never write to it.
- If you need to understand Argos code, shallow-clone the matching release
  into \`./source\` in this folder:
  \`git clone --depth 1 --branch v<version> https://github.com/${ARGOS_REPO} source\`
  (fall back to the default branch if the tag does not exist, and say so).

## 4. Check what is already known

- Search existing issues: \`gh issue list --repo ${ARGOS_REPO} --state all --search "<keywords>"\`
  (or the web UI if \`gh\` is not available).
- Check newer releases and CHANGELOG.md: if a later version fixes it, the
  answer is to update the daemon/app, not to file an issue.

## 5. Conclude

Tell the user, plainly:
- what happened and why (or your best hypothesis and how confident you are);
- whether it is a configuration problem on their side, a problem in a
  third-party agent/provider, or an Argos bug;
- a workaround if there is one.

For configuration problems, offer to fix them, but change settings only with
the user's explicit permission, through the app when possible.

## 6. File the issue (Argos bugs only)

Prefer commenting on an existing issue that matches over opening a new one: a
confirmed duplicate with fresh evidence is more useful than a second thread.

For a new issue, follow the "Issue report" template
(\`.github/ISSUE_TEMPLATE/report.yml\`): fields \`what-happened\`, \`diagnosis\`,
\`error\`, \`environment\`, \`prompt\` (optional, only if the user agrees), \`logs\`
(only the relevant lines). Use a plain, specific title. Note at the end of the
body which agent and model produced the report.

Show the user the complete title and body and get an explicit yes before
posting. Never post without it.

- If \`gh auth status\` shows a github.com login, write the title and body to
  files and create the issue through the template, so its labels apply even
  without triage permission:

      gh api graphql -f repo="$(gh api repos/${ARGOS_REPO} --jq .node_id)" -f template="Issue report" -F title=@title.txt -F body=@body.md -f query='mutation($repo:ID!,$template:String!,$title:String!,$body:String!){createIssue(input:{repositoryId:$repo,issueTemplate:$template,title:$title,body:$body}){issue{url}}}'

  Report the issue URL. If you cannot tell whether it was created, check the
  user's recent issues before retrying; never file twice.
- Otherwise, build a prefilled URL:
  \`https://github.com/${ARGOS_REPO}/issues/new?template=report.yml&title=...\`
  plus one URL-encoded parameter per field id. Keep it under 6,000
  characters, shortening fields as needed, and give the user any text that
  did not fit so they can paste it. Print the URL; open it only if asked.

## 7. Safety rules

- Never print, copy or quote API keys, tokens, passwords or pairing codes.
  The files listed as secret-bearing in CONTEXT.md must not be read whole; if
  you need one setting, extract only that key and never output credential
  fields.
- Scrub anything you quote into an issue: keys, tokens, the home directory
  path, hostnames and IPs of the user's machines, private URLs. When in
  doubt, leave it out.
- Do not modify the Argos installation, its source, or its data as a "fix".
- Do not restart the daemon or kill processes without asking: the user may be
  connected through it.
`;
