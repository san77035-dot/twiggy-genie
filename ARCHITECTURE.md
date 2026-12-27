# Architecture

```mermaid
flowchart LR
  Browser[Genie web app] -->|/api/chat| Agent[Agent: Gemini]
  Agent -->|MCP| MCP["/mcp: 8 tools"]
  Other[Any MCP client] -->|MCP + token| MCP
  Browser -->|REST| API[Commerce API]
  MCP --> Shop[shop.ts: shared rules]
  API --> Shop
  Shop --> Rules[rules.ts: diet and allergens]
  Shop --> DB[(PostgreSQL)]
```

One Node.js (TypeScript, Express) process serves everything.

| File | Job |
|---|---|
| `src/rules.ts` | Who may eat what |
| `src/shop.ts` | Search, cart, preview, order, simulator |
| `src/routes.ts` | REST API |
| `src/mcp.ts` | MCP server |
| `src/genie.ts` | Chat agent and confirmation check |
| `src/auth.ts`, `src/reset.ts` | Login, tokens, password reset |

The web agent uses the same MCP tools as outside clients, with the user's own token. REST and MCP both call `shop.ts`, so a rule cannot exist in one and be missing in the other.

## Data model

| Table | Holds | Key rules |
|---|---|---|
| `users` | login and profile | unique email, diet limited to four values |
| `api_tokens` | hashed login and MCP tokens | expire after 30 days |
| `restaurants`, `dishes` | the dataset | each dish belongs to one restaurant |
| `carts`, `cart_items` | one cart per user | one restaurant, quantity 1 to 20, version number |
| `previews` | confirmation ids | expiry and used time |
| `orders`, `order_items` | placed orders | one order per preview, prices copied at order time |
| `password_resets` | hashed reset codes | expire after 15 minutes |

Every cart, preview and order row carries or leads to a user id, and every query filters by the id from the token.

## Trade-offs

| Choice | Benefit | Cost |
|---|---|---|
| One process for API, MCP and web | Simple to run and deploy | Cannot scale the parts separately |
| Plain HTML and JavaScript front end | No build step | Harder to grow than a component framework |
| Chat history in memory | Simple | Lost on restart, works on one server only |
| Order status checked every 4 seconds | Simple and reliable | Not a live push |
| Straight-line distance for ETA | No map service needed | Ignores roads and traffic |

## Safety is in code, not in the prompt

A model can be wrong or talked into things, so the prompt is not trusted with safety.

- **Diet and allergens** are checked when a dish is added, again at preview and again at order time. An unknown diet is blocked.
- **The user id** comes only from the token. No tool accepts it as input.
- **Hidden instructions in restaurant data:** restaurant descriptions are never sent to the model. Names are still data, and even a misled model cannot get past the checks above.

## Why the confirmation id lives in code

`place_order` works only with an id from `preview_order`. The id is stored in the database and is:

- tied to one user
- usable once
- valid for 10 minutes
- cancelled when the cart changes
- checked against the cart version and total

Changes for one user run one at a time (row lock), so two requests cannot place the same bill twice.

In the web chat there is one more gate. `place_order` ignores the model's arguments. It runs only if the bill was shown in an earlier turn and the user's whole message is a clear yes. Orders above ₹2,000 need two yes replies.

**Limit:** with an outside MCP client, the server can check that a preview exists, but it cannot prove that a person approved it. `confirmedAmount` for large orders is sent by the client too. Approval there depends on the client.

## How the agent decides to ask or act

- A request with no dish, cuisine, meal, taste or price is unclear: ask one short question and call no tools.
- "Make it two" with an empty cart is unclear for the same reason.
- Otherwise act: search, read the menu, add to cart, preview, then wait for yes.
- If nothing meets the limits, say so and offer the closest safe choice.

This part is judgement, so it is in the prompt and measured by the evals.

## Other choices

- **MCP without sessions:** every request carries its own token, which keeps the server simple.
- **Delivery time** is preparation time plus straight-line distance at 25 km/h.
- **Passwords** are hashed with scrypt. Login tokens and reset codes are stored only as hashes.
- **Reset links** work once, for 15 minutes, and log out all sessions. The reply is the same for known and unknown emails.