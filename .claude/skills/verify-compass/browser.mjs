#!/usr/bin/env node
// The browser half of ./verify: one command per user action, against the one page of the Chrome
// that `./verify up` started. Run it as `./verify browser <command>`; SKILL.md lists the commands.
// Every command and its outcome is appended to $EVIDENCE/actions.log.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { chromium } from "playwright-core";

const { WEB_URL, CDP_URL, EVIDENCE, ACCOUNT_EMAIL, ACCOUNT_PASSWORD } = process.env;
if (!WEB_URL || !CDP_URL || !EVIDENCE) {
  console.error("browser.mjs is run through `./verify browser <command>`, which supplies the instance.");
  process.exit(2);
}

const USAGE = `usage: verify browser <command>
  goto <path>                                   open a path of the SPA, e.g. / or /projections/AAPL
  click  <target>                               click it
  fill   <target> --value <text>                replace a field's text (@email / @password: the run's test account)
  check  <target>                               select a radio button
  press  <key>                                  press a key on the focused element, e.g. Escape
  wait   <target> | --text <text> | --url <path> | --gone <text>
  text   <target>                               print an element's text
  value  <target>                               print a field's current value (refused for password fields)
  snapshot [--path <file>]                      ARIA snapshot of the page (printed; also saved with --path; passwords hidden)
  screenshot --path <file>                      full-page PNG
  cookies                                       cookie names and attributes for the SPA's origin (no values)
  url                                           the current address
target: --role <aria role> --name <accessible name>   or   --label <label text>
        add --in <dialog|table|list name> to look inside one named region; names match exactly
relative --path values land in ${EVIDENCE}; a --path that already exists is refused`;

const [command, ...rest] = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith("--")) flags[rest[i].slice(2)] = rest[++i] ?? "";
  else positional.push(rest[i]);
}

const fail = (message) => {
  log(`FAILED ${message}`);
  console.error(`verify browser: ${message}`);
  process.exit(1);
};

function log(outcome) {
  mkdirSync(EVIDENCE, { recursive: true });
  // The log shows the command as typed, so the account's password appears as its placeholder.
  const typed = process.argv.slice(2).map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ");
  appendFileSync(join(EVIDENCE, "actions.log"), `${new Date().toTimeString().slice(0, 8)}  browser ${typed}\n          -> ${outcome}\n`);
}

// Evidence is written once: a capture never replaces an earlier one, in the evidence directory or out of it.
const evidencePath = (path) => {
  const full = isAbsolute(path) ? path : join(EVIDENCE, path);
  if (existsSync(full)) fail(`${full} already exists, and evidence is not overwritten. Give this capture another --path.`);
  mkdirSync(dirname(full), { recursive: true });
  return full;
};

const REGION_ROLES = ["dialog", "table", "list"];

function target(page) {
  let scope = page;
  if (flags.in) {
    scope = REGION_ROLES.map((role) => page.getByRole(role, { name: flags.in, exact: true }))
      .reduce((any, next) => any.or(next))
      .first();
  }
  if (flags.label) return scope.getByLabel(flags.label, { exact: true });
  if (flags.role) return scope.getByRole(flags.role, flags.name === undefined ? {} : { name: flags.name, exact: true });
  fail("this command needs a target: --role <role> --name <name>, or --label <label>");
}

const account = (value) => {
  if (value === "@email") return ACCOUNT_EMAIL;
  if (value === "@password") return ACCOUNT_PASSWORD;
  return value;
};

if (!command || command === "help") {
  console.log(USAGE);
  process.exit(0);
}

let browser;
try {
  browser = await chromium.connectOverCDP(CDP_URL);
} catch {
  fail(`no browser at ${CDP_URL}. Run ./verify doctor.`);
}
const context = browser.contexts()[0];
const page = context.pages()[0] ?? (await context.newPage());
page.setDefaultTimeout(10_000);

const PASSWORD_FIELDS = 'input[type="password"]';
const HIDDEN = "[password hidden]";

// An ARIA snapshot prints every textbox's value, a password field's included.
async function withoutPasswords(snapshot) {
  const typed = await page.locator(PASSWORD_FIELDS).evaluateAll((fields) => fields.map((field) => field.value));
  const secrets = [...typed, ACCOUNT_PASSWORD].filter(Boolean);
  if (secrets.length === 0) return snapshot;
  return snapshot
    .split("\n")
    .map((line) => {
      const hit = secrets.some((secret) => line.includes(secret) || line.includes(JSON.stringify(secret).slice(1, -1)));
      if (!hit) return line;
      // Hide the whole value rather than the matching part, which would give away its position.
      return /^\s*- textbox\b/.test(line) ? line.replace(/: .*$/, `: "${HIDDEN}"`) : `${line.match(/^\s*/)[0]}- text: "${HIDDEN}"`;
    })
    .join("\n");
}

const where = () => page.url().replace(WEB_URL, "") || "/";
let outcome;

try {
  switch (command) {
    case "goto": {
      const path = positional[0] ?? fail("goto needs a path, e.g. /");
      if (!path.startsWith("/")) fail("goto takes a path of the SPA under test, starting with /");
      await page.goto(WEB_URL + path, { waitUntil: "load" });
      outcome = `at ${where()}`;
      break;
    }
    case "click":
      await target(page).click();
      outcome = `clicked; at ${where()}`;
      break;
    case "fill":
      if (flags.value === undefined) fail("fill needs --value <text>");
      await target(page).fill(account(flags.value));
      outcome = "filled";
      break;
    case "check":
      await target(page).check();
      outcome = "checked";
      break;
    case "press":
      await page.keyboard.press(positional[0] ?? fail("press needs a key, e.g. Escape"));
      outcome = `pressed; at ${where()}`;
      break;
    case "wait":
      if (flags.text !== undefined) await page.getByText(flags.text).first().waitFor({ state: "visible" });
      else if (flags.gone !== undefined) await page.getByText(flags.gone).first().waitFor({ state: "hidden" });
      else if (flags.url !== undefined) await page.waitForURL((url) => url.pathname + url.hash === flags.url);
      else await target(page).waitFor({ state: "visible" });
      outcome = `seen; at ${where()}`;
      break;
    case "text":
      outcome = (await target(page).innerText()).replace(/\s+/g, " ").trim();
      break;
    case "value": {
      const field = target(page);
      if (await field.evaluate((element, selector) => element.matches(selector), PASSWORD_FIELDS)) {
        fail("value does not read password fields. Read a side effect instead, e.g. the sign-in that follows.");
      }
      outcome = await field.inputValue();
      break;
    }
    case "snapshot": {
      const snapshot = `# ${where()}\n${await withoutPasswords(await page.locator("body").ariaSnapshot())}\n`;
      const full = flags.path ? evidencePath(flags.path) : undefined;
      if (full) writeFileSync(full, snapshot);
      console.log(snapshot);
      outcome = full ? `saved ${full}` : "printed";
      break;
    }
    case "screenshot": {
      const full = evidencePath(flags.path ?? fail("screenshot needs --path <file.png>"));
      await page.screenshot({ path: full, fullPage: true });
      outcome = `saved ${full}`;
      break;
    }
    case "cookies":
      outcome = JSON.stringify(
        (await context.cookies(WEB_URL)).map(({ name, httpOnly, sameSite, secure, path }) => ({ name, httpOnly, sameSite, secure, path })),
      );
      break;
    case "url":
      outcome = where();
      break;
    default:
      console.error(USAGE);
      process.exit(2);
  }
} catch (error) {
  const reason = String(error.message ?? error).split("\n")[0];
  log(`FAILED ${reason}; at ${where()}`);
  console.error(`verify browser: ${command} failed: ${reason}\n  at ${where()}. \`./verify browser snapshot\` shows what is on the page.`);
  await browser.close();
  process.exit(1);
}

log(outcome);
if (command !== "snapshot") console.log(outcome);
// Disconnects from the browser; the page stays as it is for the next command.
await browser.close();
