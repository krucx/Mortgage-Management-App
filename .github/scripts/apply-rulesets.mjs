#!/usr/bin/env node
// Push the committed rulesets (.github/rulesets/*.json) and Actions policies
// (.github/actions-policies/*.json) to GitHub, or show how they differ.
//
//   node .github/scripts/apply-rulesets.mjs              dry-run: print committed vs live, change nothing
//   node .github/scripts/apply-rulesets.mjs --dry-run    the same
//   node .github/scripts/apply-rulesets.mjs --apply      create/update both (owner approval first)
//   --repo owner/name overrides the repository (default: the current checkout's, via `gh`)
//
// It talks to GitHub through the `gh` CLI, so it runs as whoever is signed in there. Only the owner
// changes repository settings: run --apply only after the owner has approved the dry-run diff.
import { readdirSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { diffRulesets, planApply } from './lib/rulesets.mjs';

const RULESET_DIR = fileURLToPath(new URL('../rulesets/', import.meta.url));
const POLICY_DIR = fileURLToPath(new URL('../actions-policies/', import.meta.url));
export const POLICIES_NOT_CHECKED = 'Actions policies not checked: token lacks Administration read and write; run the dry run locally with an admin token to check them.';
const execFileAsync = promisify(execFile);

export function committedRulesets(dir = RULESET_DIR) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .map((f) => ({ file: f, ruleset: JSON.parse(readFileSync(`${dir}${f}`, 'utf8')) }));
}

export const committedPolicies = (dir = POLICY_DIR) => committedRulesets(dir);

async function ghApi(method, path, body) {
  const args = ['api', '-X', method, path, '-H', 'X-GitHub-Api-Version: 2022-11-28'];
  if (body) args.push('--input', '-');
  const child = execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024 });
  if (body) child.child.stdin.end(JSON.stringify(body));
  const { stdout } = await child;
  return stdout ? JSON.parse(stdout) : {};
}

// Compare (and with --apply, write) one kind of committed JSON against its endpoint. Returns whether any differs.
// A `list` that returns null means that kind could not be read and is skipped.
async function sync({ items, base, list, apply, gh, log }) {
  const existing = await list();
  if (!existing) return false;
  let drift = false;
  for (const { file, ruleset } of items) {
    const plan = planApply(ruleset, existing);
    let differs = true;
    if (plan.action === 'create') {
      log(`${ruleset.name} (${file}): not on GitHub yet; would be created.`);
    } else {
      const differences = diffRulesets(ruleset, await gh('GET', `${base}/${plan.id}`));
      differs = differences.length > 0;
      log(differences.length
        ? `${ruleset.name} (${file}): live differs from committed:\n  ${differences.join('\n  ')}`
        : `${ruleset.name} (${file}): no drift.`);
    }
    drift ||= differs;
    if (apply && differs) {
      if (plan.action === 'create') await gh('POST', base, ruleset);
      else await gh('PUT', `${base}/${plan.id}`, ruleset);
      log(`  applied (${plan.action}).`);
    }
  }
  return drift;
}

export async function run({ args, gh = ghApi, log = console.log, repo, rulesets = committedRulesets(), policies = committedPolicies() }) {
  const unknown = args.filter((a) => !['--dry-run', '--apply'].includes(a));
  if (unknown.length) throw new Error(`Unknown argument: ${unknown.join(' ')}`);
  const apply = args.includes('--apply');
  if (apply && args.includes('--dry-run')) throw new Error('Use --dry-run or --apply, not both.');

  const rulesetBase = `/repos/${repo}/rulesets`;
  const policyBase = `/repos/${repo}/actions/policies`;
  let drift = await sync({ items: rulesets, base: rulesetBase, list: () => gh('GET', rulesetBase), apply, gh, log });
  // Actions policies are a separate endpoint (its list is wrapped in { policies }), never /rulesets.
  // A read-only token cannot list policies. A dry-run warns and carries on; --apply must not.
  const listPolicies = async () => {
    try {
      return (await gh('GET', policyBase)).policies ?? [];
    } catch (error) {
      // gh puts GitHub's answer in stderr; the message only says the command failed.
      const reason = `${error.stderr ?? ''}${error.message}`.trim().split('\n')[0];
      if (!apply && /\b(403|404)\b|Resource not accessible/.test(reason)) {
        log(`::warning::${POLICIES_NOT_CHECKED}`);
        return null;
      }
      throw new Error(`Cannot read ${policyBase}: ${reason}. If this is a permission error, GitHub documents this endpoint under Administration: Read and write (Read-only is not enough), so the token needs that on this repository.`);
    }
  };
  drift = await sync({ items: policies, base: policyBase, list: listPolicies, apply, gh, log }) || drift;
  if (!apply) log(drift ? 'Dry-run: drift found; nothing changed. Re-run with --apply after owner approval.' : 'Dry-run: no drift.');
  return drift && !apply ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--repo');
  const repoArg = i >= 0 ? argv.splice(i, 2)[1] : undefined;
  const repo = repoArg ?? (await ghApi('GET', '/repos/{owner}/{repo}')).full_name;
  run({ args: argv, repo }).then((code) => process.exit(code), (error) => { console.error(error.message); process.exit(2); });
}
