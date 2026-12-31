# Security policy & checklist

VibeCheck grades public GitHub repositories. The only attacker-controlled inputs
are (a) a repo URL string, (b) the content of a public repo, (c) the LLM's reply.
Everything else is ours. Normative spec: [docs/security.md](docs/security.md).

## Reporting

Open an issue at https://github.com/webdevshayan/vibecheck/issues — do not post
exploits with reproduction payloads publicly.

## Pre-release checklist (docs/security.md §7)

- [x] SSRF via crafted URL — host allowlist + regex captures + single fetch surface (`src/lib/github/guard.ts`, `src/lib/github/client.ts`)
- [x] Giant repo / decompression bomb — `meta.size` precheck, 50MB stream cap, 200MB decompression ceiling
- [x] Path traversal on extract — tar-slip filter, symlinks never followed
- [x] Prompt injection via repo text — structured findings only; zod-validated output; no raw HTML render (`react/no-danger` = error)
- [x] Cache-bypass DoS — rate limit consumes before the cache check
- [x] DB enumeration via slug — 128-bit random slugs, no sequential ids in URLs
- [x] Secret leakage in logs/commits — server-only env, redacted fetch logging, `.env*` gitignored
- [x] Rate-table as IP history — hashed IP key with daily-rotating salt

## Secrets handling

`GH_TOKEN`, `LLM_API_KEY`, `DATABASE_AUTH_TOKEN` are server-only env vars:
never `NEXT_PUBLIC_*`, never logged, never serialized into responses or DB rows.
CI injects secrets from the platform; no secret files exist in this repository.
