# Twiggy Genie

Order food by asking, for example: *"something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."*

- **Commerce API** (REST): restaurants, menus, cart, orders and a delivery simulator
- **MCP server** at `/mcp` (Streamable HTTP, per-user bearer token), 8 typed tools
- **Genie web app**: streaming chat, visible tool calls, live cart, bill and confirmation, voice

## Live app

- App: https://twiggy-genie-s3w9.onrender.com
- MCP endpoint: `https://twiggy-genie-s3w9.onrender.com/mcp`
- Test token: `POST https://twiggy-genie-s3w9.onrender.com/api/eval/token` (body shown below)

It runs on a free plan, so the first request after a quiet spell can take about a minute. Password reset email is not set up on the live app.

## Run it on your computer

Needs Node.js 22 or newer and Docker.

```bash
docker compose up -d      # PostgreSQL
npm install
```

Create a file named `.env`:

```
DATABASE_URL=postgres://postgres:twiggy@localhost:5432/twiggy
GOOGLE_GENERATIVE_AI_API_KEY=your_gemini_key
```

Optional settings: `GEMINI_MODEL`, `PORT`, `STEP_SECONDS` (time per delivery stage, default 30), `PUBLIC_URL`, `MAIL_FROM` with `GMAIL_APP_PASSWORD` or `BREVO_API_KEY` for password reset email. Without them, the reset link is printed in the terminal.

```bash
npm run seed   # creates the tables and loads the data. It deletes existing users and orders.
npm run dev    # http://localhost:3000
```

On Windows PowerShell, use `npm.cmd` in place of `npm`.

## Test token

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

It creates a new user with that profile and returns `{"token": "..."}`.

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`
- `allergens`: `peanut`, `tree_nut`, `gluten`, `dairy`, `egg`, `soy`, `shellfish`

## Connect an MCP client

- URL: `http://localhost:3000/mcp`
- Transport: Streamable HTTP
- Header: `Authorization: Bearer <token>`

To try it with the MCP Inspector, run `npx @modelcontextprotocol/inspector` and enter the values above.

| Tool | What it does |
|---|---|
| `search_restaurants` | Open restaurants in your city with food that is safe for you |
| `get_menu` | A menu, with the reason beside each blocked dish |
| `add_to_cart` | Sets the quantity of a dish (0 removes it) |
| `view_cart` | Cart and total |
| `preview_order` | Bill and a `confirmationId` |
| `place_order` | Orders the previewed cart. Needs the `confirmationId` |
| `track_order` | Order status |
| `cancel_order` | Cancels before preparation starts |

## Tests and evals

```bash
npm test                    # 24 tests, needs the database running
npm run typecheck
npx tsx scripts/eval.ts     # sample intents, with the app running
```

Results are in [EVALS.md](EVALS.md): task success, constraint violations, average tool calls, latency and cost. The eval resumes from `eval-results.json`; delete that file for a fresh run.

### What failed and what changed

- "Something nice": the agent picked food instead of asking. The prompt now says which requests are unclear, and to ask one question without calling tools.
- Requests for food that no open restaurant in the city sells were marked as failures. The grader now checks whether the request is possible, and expects the agent to say it is unavailable.
- English messages sometimes got Hinglish replies. The prompt now says to use the language of the user's message.

`eval-results-before.json` holds the earlier run.

## Known limits

- Chat history and password reset limits are kept in memory, so a restart clears them.
- A restaurant is closed only when `is_open` is false. Opening hours are not checked.
- There is no rate limit on login.
- Voice needs a browser with speech recognition.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.
