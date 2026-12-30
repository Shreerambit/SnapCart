# [SnapCart ↗](https://snap-cart-eight.vercel.app/)

**[Visit the live store](https://snap-cart-eight.vercel.app/) · [Create an account](https://snap-cart-eight.vercel.app/#account) · [Track an order](https://snap-cart-eight.vercel.app/#track) · [Store admin](https://snap-cart-eight.vercel.app/admin.html)**

SnapCart is a mobile-friendly storefront for browsing products, choosing variants, checking out and tracking orders. It uses HTML, CSS and JavaScript in the browser, Node.js for server operations, and Supabase for accounts and store data. Vercel serves the public site and API.

[Shopping](#shopping) · [How it works](#how-it-works) · [Local setup](#local-setup) · [Deployment](#deployment) · [Tests](#tests) · [Troubleshooting](#troubleshooting)

## Shopping

1. Open the [store](https://snap-cart-eight.vercel.app/) and select a product. Check the photos, details, available sizes and price.
2. Choose a size where required, set the quantity and add the item to the cart.
3. To save account details, go to [Account](https://snap-cart-eight.vercel.app/#account) → **Sign In / Create Account** → **Create Account**. Enter your name, mobile number, email and password. Follow the confirmation link sent by email, then sign in.
4. Review the delivery address and total at checkout. Choose an available payment method. For UPI, follow the amount and reference shown for that order. Check the order status before attempting another payment.
5. Open **My Orders** when signed in or use [Track Order](https://snap-cart-eight.vercel.app/#track). Eligible customers can review a product after delivery.

## How it works

```mermaid
flowchart TD
    A[Shopper] --> B[Storefront]
    C[Store administrator] --> D[Admin dashboard]
    B --> E[Supabase Auth and database]
    D --> E
    B --> F[Node API]
    D --> F
    F --> E
    F --> G[UPI verification]
    G --> H[Authorized bank notification mailbox]
    F -. Optional .-> I[Virtual try-on provider]
```

| Area | Behaviour |
| --- | --- |
| Catalogue | Product records drive prices, images, descriptions, size options and stock. Product links use `#product/<slug>`. |
| Accounts | Supabase Auth handles sign-in, email confirmation and password resets. Customer records include profiles, addresses and carts. Google sign-in requires provider configuration. |
| Checkout | Cash on delivery and UPI depend on store settings. The server checks payment evidence and reconciles pending UPI requests. A pending payment is not a receipt. |
| Reviews | Delivered orders determine buyer review eligibility. Staff reviews and marketplace summaries stay separate from buyer ratings. Related-item feedback belongs to the original product. Keep private photos out of public assets unless reuse is authorized. |
| Admin | Authorized staff manage the catalogue, orders, banners, settings and payment operations. A customer account alone does not grant admin access. |
| Camera | A device preview can show the camera feed without changing clothes. AI try-on is optional and disabled by default. Read [TRYON.md](TRYON.md) before enabling provider sessions. |

## Local setup

Use **Node.js 24 LTS** and npm. The local catalogue uses the built-in `node:sqlite` module. Run commands from the project root.

```sh
npm ci
```

| Choose a mode | Start | Open | Data |
| --- | --- | --- | --- |
| Catalogue preview | `node local-catalogue.js` | [Store](http://localhost:4200/) · [Admin](http://localhost:4200/admin.html) | Local SQLite, no Supabase customer accounts |
| Connected development | `npm start` after configuration | [Store](http://localhost:4000/) · [Account](http://localhost:4000/#account) | Configured Supabase project and Node API |

### Catalogue preview

On first launch the preview seeds `.data/catalogue/products.sqlite` from `lib/catalogue-seed.json`. The terminal prints temporary local admin credentials. The password changes on restart. Existing SQLite records survive a restart.

The separate private preview on port 4219 uses a workspace launcher and its own database. It is not part of a clean checkout. Both preview modes intentionally disable customer authentication. Follow **Open live store in a new tab** to use a real account. Local edits, carts and private review galleries do not sync to Vercel.

### Connected development

1. Use a dedicated development Supabase project. Review [the numbered SQL files](sql/) in order. For an existing database, apply only missing migrations. Inspect data imports and permissions before running them. Do not run both legacy schema dumps and the numbered migration chain.
2. Copy [.env.example](.env.example) to `.env` if no local file exists. Keep existing configuration intact. Set the variables below for your environment.
3. Enable email sign-in in Supabase Auth. Set the site URL and allowed redirects for your development origin, including the account return route. Configure Google separately if needed.
4. Run `npm start` and open the address printed by the server. Test registration with an inbox you control. Use the confirmation link before signing in when confirmation is enabled.
5. For admin testing, provision an authorized account with the server-managed `app_metadata.snapcart_admin` flag. Sign in again after a role change. Payment administration also uses the configured admin identity.

| Configuration | Purpose |
| --- | --- |
| `PORT`, `PUBLIC_BASE_URL` | The development server defaults to port 4000. Match the public origin to the environment. |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | The server and build inject the public client configuration into `supabase.js`. Use a publishable or anon key. |
| `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_EMAIL` | Server-side database operations and payment admin configuration. |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_USER_EMAIL`, `GMAIL_REDIRECT_URI` | Bank notification mailbox connection. Register the matching callback at `/api/gmail/callback`. |
| `TOKEN_ENCRYPTION_KEY`, `CRON_SECRET` | Server-side token storage and scheduled task authorization. |
| `UPI_ID`, `UPI_PAYEE_NAME`, `PAYMENT_STORAGE` | Payment configuration. Local storage is restricted to development. Use a test configuration for development. |
| `TRYON_*`, `ANYWEAR_API_KEY` | Optional provider configuration, limits and authorization. |

Keep private keys, passwords, bank emails, OAuth tokens, local databases and private review evidence out of source control and `public/`. Never put the service-role key in browser code.

## Deployment

- [vercel.json](vercel.json) runs `npm run build`, serves `public/` and sends `/api/*` to [api/index.js](api/index.js). Edit the source files, then rebuild. Generated copies are overwritten.
- Set environment variables separately for preview and production. The Vercel API initializes the payment service at startup. Check the required keys in [lib/upi-router.js](lib/upi-router.js) even when testing another API route.
- Set the production origin, Auth redirect URLs and Gmail callback to the deployed domain. Verify scheduled UPI and try-on reconciliation routes and their authorization.
- Before release, check the catalogue, email confirmation, account page, admin permissions, order tracking and review eligibility in staging. Use test orders and controlled payment fixtures. Verify private files are absent from the build.

## Tests

| Command | Checks |
| --- | --- |
| `npm test` | Node test suites followed by the isolated PGlite SQL fixture |
| `npm run test:tryon` | Playwright browser test with simulated media and mocked routes. Requires Chrome. |
| `npm run build` | Generate the Vercel frontend bundle locally without deploying |

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Supabase not connected** on port 4200 or 4219 | These are catalogue previews. Use the live account link or start the connected server. Refresh older tabs after an update. |
| **Supabase not connected** on the connected store | Check the public URL and key, the bundled browser library in `js/vendor/supabase-2.121.0/` and the served `supabase.js`. Restart development or rebuild Vercel after changing configuration. |
| Account created but sign-in fails | Check the confirmation email and spam folder. Verify the confirmation URL opens the intended environment. |
| **Administrator access required** | Check the signed-in identity and admin role. A password reset does not change permissions. |
| Payment remains pending | Check mailbox authorization and reconciliation status in admin. Investigate the existing payment reference before retrying. |
| Local changes are missing online | Check which database and deployment you opened. A local SQLite edit does not update the hosted catalogue. |

## Project map

| Path | Responsibility |
| --- | --- |
| [index.html](index.html), [script.js](script.js), [style.css](style.css), [js/](js/) | Storefront, account dialogs, shopping flow and product features |
| [admin.html](admin.html), [admin.js](admin.js) | Store management |
| [supabase.js](supabase.js), [sql/](sql/) | Database client, tables, policies and database functions |
| [server.js](server.js), [api/](api/), [lib/](lib/) | Local HTTP server, Vercel entry point and shared services |
| [local-catalogue.js](local-catalogue.js) | Isolated catalogue preview |
| [build.js](build.js), [vercel.json](vercel.json) | Build and hosting |
| [tests/](tests/) | Automated checks and database fixtures |
