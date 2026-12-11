---
id: "issue-0014"
title: "Improve MCP reliability and prevent duplicate tickets"
type: "bug"
status: "closed"
created: "2026-12-11T00:00:00.000Z"
updated: "2026-12-11T00:00:00.000Z"
---

## Description

Deep review found that OpenCode can report the Vibe Ticket Tracker MCP as unavailable, and retries/fallbacks can create multiple identical tickets. Fix the MCP interoperability, make ticket creation safe to retry, correct the agent recovery guidance, improve local server safety and diagnostics, and add real-client regression coverage. Keep all work in this single issue.

### Review findings and proposed work

#### Critical — MCP transport compatibility

`backend/src/mcp/index.ts` hand-implements MCP over HTTP POST. Its `initialize` handler returns a JSON array containing a JSON-RPC response and `notifications/initialized` in the same response, instead of a valid response object with notification handling appropriate to the transport. It advertises only protocol `2024-11-05` and does not implement Streamable HTTP behavior expected by current OpenCode remote MCP configuration. Existing tests assert the custom response format and therefore reinforce the incompatibility.

**Plan:** Add interoperability tests using a real MCP client and the transport supported by OpenCode. Replace only the protocol/transport layer with a maintained standards-compliant implementation, retaining Express, REST routes, and existing ticket-domain/storage functions. Check SDK and transport compatibility with the declared Node.js minimum before choosing a package.

#### Critical — ticket creation is not idempotent

`backend/src/storage/ticket.ts:createTicket` creates a new file on every successful call and has no request idempotency key. A repeat after a timeout, retry, or fallback can therefore create a second ticket. REST and MCP both ultimately use this non-idempotent operation.

**Plan:** Add an idempotency key to ticket creation and persist enough information to return the same ticket for repeated or concurrent requests. Apply the behavior consistently to MCP and REST, while preserving intentional separate creates. Add tests for repeated calls, concurrent calls, and a lost/ambiguous response.

#### High — agent recovery instructions encourage duplicate work

`VIBE-TICKET-TRACKER-SKILL-TEMPLATE.md` says not to immediately repeat a timed-out create, but then directs the agent to retry the same create after a wait and to fall back to REST and direct file creation. Those routes do not share deduplication. List-before-create similarity checks are useful but cannot prevent races or prove that a timed-out request did not persist.

**Plan:** Rewrite the recovery guidance to inspect/list for an existing result after an uncertain outcome and avoid switching creation routes or issuing a new create until absence is established. Once idempotency is implemented, retries must reuse the same idempotency key. Keep list-before-create as a helpful similarity check, not as the correctness guarantee.

#### High — local server exposure and lifecycle diagnostics

`backend/src/index.ts` binds with `app.listen(port)` and no explicit host or listener error handling. This can expose an unauthenticated local ticket API beyond loopback depending on host defaults. CORS is unrestricted, and REST/MCP include destructive operations. The CLI spawns a child server but does not clearly report startup/bind errors.

**Plan:** Default to loopback for local-only use; surface startup and bind errors; document/opt into non-loopback exposure intentionally; narrow CORS where appropriate; and document the lack of authentication if remote exposure is supported. Preserve user data and do not stop the running application during verification.

#### Medium — validation and error semantics

The create tool schema requires `type` although the handler defaults it. Most MCP errors are reported as generic internal errors (`-32603`), including invalid input or missing tickets, and raw exception messages are returned.

**Plan:** Align tool schemas and handler behavior; validate arguments at the boundary; distinguish invalid arguments, missing records, and internal errors; test actual client-visible error results.

#### Medium — test coverage reflects the custom implementation

Current MCP E2E tests manually POST JSON and assert on the custom response shapes. Race tests currently expect repeated same-title submissions to create two tickets. There are no real-client interoperability tests or tests for ambiguous create/retry outcomes.

**Plan:** Add SDK-client tests for transport negotiation, discovery, tool listing/calls, resources, and errors; add idempotency/fault tests; update race tests to distinguish intentional new creates from retries of one logical operation.

### Suggested implementation sequence

1. Fix the installed skill/template recovery guidance so it does not prescribe blind retries or alternate create routes after uncertain outcomes.
2. Implement create idempotency across MCP and REST, including concurrency and lost-response tests.
3. Replace the handwritten MCP transport only, retaining the Express app and ticket domain functions.
4. Verify discovery and tool calls with OpenCode/current config and document MCP diagnostics.
5. Harden local-server defaults/startup diagnostics and update README/setup guidance and regression tests.

### Files expected to change

- `VIBE-TICKET-TRACKER-SKILL-TEMPLATE.md`
- `VIBE-TICKET-TRACKER-AGENTS-TEMPLATE.md` and/or `.agents/AGENTS.md` only where necessary to make instructions correct and consistent
- `README.md`
- `backend/src/mcp/index.ts`
- `backend/src/index.ts`
- `backend/src/api/tickets.ts`
- `backend/src/storage/ticket.ts`
- backend package metadata/lockfile if an MCP library is selected
- MCP and ticket API E2E tests under `backend/e2e/`
- Any focused helper/module/test files needed for idempotency or transport integration
- This ticket file

### Tasks

- [x] Confirm latest OpenCode remote MCP configuration and protocol behavior against current documentation.
- [x] Decide on an MCP SDK/transport compatible with the supported Node.js version; avoid unnecessary application-wide rewrite.
- [x] Implement and test idempotency across REST and MCP.
- [x] Correct skill and agent guidance for duplicate prevention, retries, ticket creation, and verification.
- [x] Implement standards-compliant MCP transport and real-client interoperability tests.
- [x] Harden local binding and improve server startup/error diagnostics.
- [x] Update README/setup/diagnostic documentation.
- [x] Run backend tests/build and frontend build as required by repository instructions.
- [x] Verify the backend remains available for manual review; do not stop it.

### Acceptance criteria

- [ ] Direct OpenCode UI/CLI connection has not been confirmed in this environment. Current OpenCode docs and the official SDK client test confirm the compatible Streamable HTTP configuration; manual OpenCode connection verification remains.
- [x] MCP initialization/discovery/transport responses are standards-compliant and tested with a real MCP client rather than only hand-built HTTP requests.
- [x] Repeating a create request with the same idempotency key returns the original ticket and does not add another; behavior is race-safe and tested across REST and MCP.
- [x] An uncertain create outcome does not lead the skill to blindly create again through MCP, REST, or direct file writing.
- [x] Separate intentional creates remain possible, including tickets with matching titles when the caller uses a new idempotency key.
- [x] Local-only server defaults bind to loopback, and startup/bind failures are clearly reported.
- [x] README and setup guidance explain server startup, OpenCode connection verification, and recovery from unavailable MCP.
- [x] Tests/builds pass, and the app remains running for manual review.

## Tasks and Notes

- The project MCP and REST services were not running during review. Existing `.vibe-tracker` ticket files were present, but no project config was present. This ticket was created directly in `.doc` as allowed by the skill-template fallback.
- Repository was clean on `main` before this ticket was created.
- OpenCode documentation reviewed at https://opencode.ai/docs/mcp-servers/: remote servers use Streamable HTTP, current protocol is `2026-07-28`, and remote setup uses `opencode mcp add <name> --url <endpoint>`. The MCP v2 packages selected require Node.js 20+, so the package engine and README now state that minimum.
- An isolated OpenCode CLI config was inspected, but `opencode mcp list` did not report the temporary project server; direct connection verification is therefore left for manual review.
- Local npm tarball testing found and fixed a packaging regression: the published root package excluded `backend/`, so all runtime dependencies (including MCP SDK dependencies and `commander`) must be declared in the root manifest. The publishing guide now documents this and the Node.js 20 minimum.

## Changes

### Files modified

- `README.md`
- `PUBLISHING.md`
- `VIBE-TICKET-TRACKER-AGENTS-TEMPLATE.md`
- `VIBE-TICKET-TRACKER-SKILL-TEMPLATE.md`
- `package.json`, `package-lock.json`
- `backend/package.json`, `backend/package-lock.json`
- `backend/src/index.ts`, `backend/src/mcp/index.ts`, `backend/src/api/tickets.ts`
- `backend/src/storage/ticket.ts`, `backend/src/storage/ticket-schema.json`
- `backend/e2e/api-tickets.spec.ts`, `backend/e2e/mcp-client.spec.ts`
- `backend/e2e/mcp-resources.spec.ts`, `backend/e2e/mcp-tools.spec.ts`
- `backend/e2e/race-condition.spec.ts`, `backend/e2e/version.spec.ts`
- `backend/e2e/shared/make-request.ts`
- `backend/e2e/shared/global-setup.cjs`, `backend/e2e/shared/global-teardown.cjs`

### Code changes summary

- Replaced the handwritten POST-only MCP protocol with the official SDK's Express and Streamable HTTP transport. Added a real SDK client regression test covering protocol negotiation, discovery, tool calls, resource listing/reading, and retry-safe creates.
- Added SHA-256 keyed idempotency metadata to ticket files, payload mismatch validation, a filesystem lock for cross-process create serialization, and a monotonic ticket sequence file so deleted latest tickets do not cause ID reuse.
- Added REST idempotency support via `Idempotency-Key` and body `idempotency_key`, with repeat/concurrency/mismatch regression tests.
- Bound the service to loopback, restricted CORS to loopback web origins, and report bind errors. Updated README with current OpenCode setup, connectivity checks, Node 20 requirement, and unauthenticated exposure warning.
- Rewrote agent recovery instructions to prohibit blind retries and route-switching after uncertain creates; retries reuse the original key.
- Fixed E2E test-server cleanup to track and terminate the exact spawned process rather than relying on `lsof`.

### Acceptance criteria outcomes

- Backend TypeScript build: passed.
- Backend E2E: 110 passed.
- Frontend production build (`npm run build:ui`): passed.
- `npm pack` and install of the generated v1.0.3 tarball into a clean project passed; `npx vibe-ticket-tracker --help` works with Node 22.
- `git diff --check`: passed.
- Port 61000 backend was not running during review, so it was started with the rebuilt server and left running for manual review.
- OpenCode itself was not launched in this environment; transport interoperability was exercised with the official MCP SDK client and configuration/protocol behavior was checked against current OpenCode docs.
