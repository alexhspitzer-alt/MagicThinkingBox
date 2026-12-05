# Magic Thinking Box

A clone of [Magic Laborer Box](https://github.com/alexhspitzer-alt/MagicLaborerBox) with its own Google Sheets job queue and bridge. It runs chat, image generation, and queued text jobs on your device.

## Run locally

```sh
ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci
npm run build
npm run preview -- --port 5173 --strictPort
```

Open [localhost:5173](http://localhost:5173). This is the bridge's default allowed origin.

## Quick plan

See [PLAN.md](PLAN.md). Cloud supervision happens through Google Sheets tools in a conversation; browser workers process small rows independently. This version has no cloud API billing or unattended supervisor.

## Google setup

1. Open the Thinking Box queue spreadsheet and select **Extensions → Apps Script** to open its bound script project.
2. Paste `google/Code.gs` into `Code.gs`. Add an HTML file named `Bridge` with `google/Bridge.html`. Enable the manifest file in Project Settings and use `google/appsscript.json` to limit requested access to Google Sheets.
3. Run `initializeThinkingQueue` once from the editor. It records this spreadsheet's ID and creates a private worker key in **Project Settings → Script Properties**. The `Jobs` tab must have the headers below.
4. Deploy as a **Web app**, execute as **Me**, access **Anyone**. The bridge page is reachable anonymously, but every queue operation requires the private worker key. The Sheet itself stays private.
5. Enter the deployed web app URL and the `WORKER_TOKEN` from Script Properties in the app. Use a unique worker ID on each device. The app remembers its endpoint and ID. After a successful connection, it saves the worker key in an app-scoped cookie for one year and prefills it on future visits.
6. Connect, select and load a text model, then **Start worker**. **Pause after job** finishes the current generation and uploads its answer before pausing.

For a different development or hosting URL, change `ALLOWED_ORIGIN` in Script Properties to that URL's origin. Update the web app deployment after script code changes.

The bridge uses a hidden HtmlService iframe and `google.script.run`, avoiding cross-origin fetch/CORS assumptions. Messages carry a random per-connection channel; both sides verify origins. Google authentication is used to deploy/authorize the script, not embedded in the static app. The worker key grants claim/heartbeat/completion access to this queue; it does not grant arbitrary spreadsheet editing.

## Queue columns

Keep the `Jobs` tab and these headers in their exact order:

| Column | Field | Purpose |
| --- | --- | --- |
| A | Job ID | Unique, stable, nonblank identifier |
| B | Status | `Ready`, `Working`, `Done`, `Needs review`, `Error`, or `Accepted` |
| C | Instructions | A narrow task the small model can follow |
| D | Input | Text data for this job |
| E | Output format | `choice:A\|B` for fixed choices; `json` for strict JSON parsing; otherwise text or a described format |
| F | Max output tokens | Integer 1–2048; also capped by the selected model |
| G | Result | Worker output |
| H | Worker | Claiming device ID |
| I | Lease until | ISO timestamp, renewed once a minute |
| J | Lease token | Random claim identity |
| K | Attempts | Claim count; limited to 3 |
| L | Model | Actual selected model ID |
| M | Finish reason | Model's generation finish reason |
| N | Updated | ISO timestamp |
| O | Error | Generation/format/context failure |
| P | Review | Supervisor notes |
| Q | Dependencies | Optional notes for planning multi-step work |
| R | Stage | Optional group name for multi-step work |
| S | Lease hours (optional) | Positive hours for this job; blank defaults to 24. Fractions allowed: `0.25` = 15 minutes. |

To add work, append rows with A–F filled and B = `Ready`. Worker prompts contain the instruction and input separated by a blank line. Fixed-choice jobs also receive a list of allowed choices. Model input includes only the current row's instruction and data; it never includes chat history or other jobs. Keep batches small. A conservative UTF-8 byte check protects context headroom; non-English data may require smaller chunks. Split a too-large job across rows.

Add a tag such as `[temperature=0.5]` at the start of the Instructions cell to set the job’s temperature. To override it, enter a value from 0 to 2 in **Job temperature override** before starting the worker. The browser remembers this field. Clear it to follow each job’s temperature. The setting applies to the Google queue only.

The model picker groups shorter-context and reduced-memory options under **Low memory**. Start with SmolLM2 360M on a device with GPU float16, or try TinyLlama 1.1B on a device without it. The model details show context and output limits.

A completed model response is `Done` only if nonempty and normally terminated; JSON jobs must also parse. This is a format check, not a correctness judgment. The cloud supervisor reviews outputs and may mark them `Accepted`, put notes in P, or set B back to `Ready` after revising instructions. Reset K deliberately if retrying past the three-attempt limit. Do not edit, sort, or reset active `Working` rows; pause workers first. Workers coordinate with each other using a script lock, but manual and connector edits do not use that lock.

### Fixed-choice jobs

Set column E (**Output format**) to `choice:YES|NO` for a binary decision, or `choice:A|B|C|D` for multiple choice. In **Instructions**, explain what each choice means and how to decide. Use two or more distinct choices separated by `|` and give the model enough output tokens to finish. WebLLM constrains the answer to the listed choices and the worker writes the exact selected choice into **Result**. Malformed choice lists or incomplete answers are marked **Needs review**. A blank format uses the usual text generation.

## Recovery

Claims expire after 24 hours without a heartbeat by default. Optional column S, headed `Lease hours`, overrides this per job (for example `0.25`, `1`, or `6`). Each heartbeat renews the lease using that row’s current setting. Invalid values are flagged for review. After updating `google/Code.gs`, publish a new version of the existing Apps Script web app deployment for this duration to take effect. Another worker can then reclaim the job. The old claim cannot overwrite the new one. Completed answers are saved to browser storage before upload, and retried before claiming another job. Upload acknowledgement is idempotent, including when Google's first response was lost.

If a tab closes during generation, incomplete output is not checkpointed: the expired job restarts. If it closes after the answer was saved, reconnect to the same endpoint/worker ID and start to retry submission. A stale saved answer is retained for downloading and supervisor review. Use **Download pending result**, then **Remove pending result** to clear it when appropriate. Storage-full errors pause the worker; the visible output can be copied. Clearing browser data removes saved results and cached models.

Only one Thinking Box worker tab runs per browser origin through Web Locks. Separate devices can run concurrently. Keep the tab visible during long generations. Google connectivity is needed to claim and upload, and inference runs locally.

Worker input is untrusted data: the model has no browser tools, and its response is displayed as text and written as literal cell text. It cannot execute commands. Results beginning with formula characters are escaped before writing to Sheets.

## Build and deploy

```sh
npm ci
npm run test:queue
npm run build
```

GitHub Actions builds the app and runs the queue tests. It deploys to GitHub Pages when Pages is configured with **GitHub Actions** as its source. Thinking Box has its own queue connection, app cache, and chat and image histories. Model files cached under the same origin can be reused.

Essential checks cover authentication, exclusive claims, lease recovery, stale-worker rejection, idempotent completion, attempt limits, duplicate IDs, and literal spreadsheet output. An actual deployed Google bridge handshake must be checked once after deployment; local mocks do not establish Google's iframe behavior.

## Queue connection

Connect your private queue through the app’s worker panel. No private spreadsheet IDs or worker keys are published in this repository.

Version 0.2 simplifies worker prompts and checks for app updates while preserving offline fallback and existing model caches.

### Recovering interrupted Google requests

Leases still default to 24 hours and honor each row's **Lease hours** override.
The worker persists a unique claim ID before contacting Google. Three failed claim
requests trigger an explicit release; retrying the same claim cannot take another job.
Release is acknowledged and retried, and pending release intent survives reloads.
The bridge records cancellation so a delayed request cannot reclaim a released job.
Only the matching worker and lease can be released; completed or reassigned jobs stay intact.
Network recovery refunds the claim attempt rather than consuming the inference retry limit.

After eight failed result uploads, the worker saves a separate local backup and
releases the job for regeneration. Download pending result retrieves the pending
result or latest recovery backup. All recovery copies remain in local storage under
`magic-thinking.retained.<lease>`. If Google cannot acknowledge release, the worker
pauses with its pending state retained; Start retries it when Google is reachable.
A complete Google outage still requires connectivity before any server claim can be released.

Deploy the updated `google/Code.gs` to the existing Apps Script deployment **before**
refreshing the worker. The new worker checks recovery protocol version 1 during
connection and refuses an older bridge rather than silently leaving claims stranded.

## Scene inquiry

With the updated bridge deployed, connect the Thinking Box queue, load a text model, and choose **Start scene inquiry**. The model picks a book or movie and a specific scene. It keeps that goal for the run, asks its own questions about missing details, and uses the findings it reads back from Sheets to pick the next question and write the scene description.

The bridge creates **Scene Memory** on first use. Its standing guidance in **B2** carries forward to new runs. **Scene Inquiry** logs the goal, questions, findings, stopping decision, and final description or error. Use **Run ID** and **Step** to follow a particular inquiry. The prototype allows up to five question attempts, skips exact repeats, and asks for at least two findings before writing the final paragraph. It uses the selected local model's recollection of the work.
