# Mihwar

Mihwar is an Arabic-first operations app for field installation teams, warehouses, and repair centers. It tracks who holds each device, which orders have been installed, and how stock changes across branches.

[Open Mihwar](https://mihwar.afaq-cloudflare.workers.dev) · [Build checks](https://github.com/Ahmed-Almohamed/mihwar/actions/workflows/check.yml)

## 🧭 What Mihwar handles

| Workflow | What you can do |
| --- | --- |
| 📦 Inventory and custody | Issue stock to technicians, handle returns, and review stock counts before approval. |
| 📷 Installations | Record a Salla order or customer phone number, an installation fee, and a photo. |
| 🛠️ Repairs and warranty | Track repair outcomes and warranty replacements alongside their stock movements. |
| 📊 Reporting | Review movements by branch or store, reconcile installations against Salla orders, and export reports to Excel. |
| 👥 Staff accounts | Create administrator, warehouse, installation technician, and maintenance accounts. City and mobile number are optional. Installation technicians are assigned to one or more stores in their branch. They can also be allowed to issue devices from their own stock and submit counts for approval. |
| 🔄 Odoo | Import the catalog and warehouse locations, then deliver inventory events through an ordered retry queue. |

## 💻 Run locally

The Windows offline preview requires Node.js 22.13 or later.

- Run `start-offline.cmd` and open [http://127.0.0.1:8789](http://127.0.0.1:8789). The offline launcher runs without an internet connection or installed npm dependencies.
- For a mobile preview, stop the first launcher and run `start-mobile-offline.cmd`. Open the Wi-Fi preview URL on a phone connected to the same trusted network.
- On a fresh local instance, use the setup token printed by the launcher to create the first administrator. Subsequent launches reuse the local database.

Use Node.js 24 for the same toolchain as GitHub Actions.

```sh
npm ci
npm run check
npm run build
```

For local development with Wrangler, run `npm run db:local` followed by `npm run dev`.

## ☁️ Deploy to Cloudflare

1. Create a D1 database named `mihwar-db` and set `d1_databases[0].database_id` in `wrangler.jsonc`.
2. Sign in to Wrangler and run `npm run db:remote`. Apply new migrations before publishing code that uses them.
3. On the first deployment, use `npm run deploy -- --secrets-file /path/to/secrets.json` with a strong random `SETUP_TOKEN` in the secrets file. Use `npm run deploy` for later updates.
4. Open the Worker URL and create the first administrator. Remove the Cloudflare `SETUP_TOKEN` secret after setup, then manage staff under Settings.
5. Keep production credentials, database files, and uploaded photos outside the repository.

Cloudflare Workers serve the app and API. D1 stores operational data and installation photos. The browser compresses large installation photos before upload.

## 🔗 Connect Odoo 19

- Configure `ODOO_URL`, `ODOO_API_KEY`, and `ODOO_COMPANY_ID`. Set `ODOO_DATABASE` when the deployment needs an explicit database name.
- The JSON-2 connector reads `product.product` and `stock.warehouse`. Grant it access to write the event model, which defaults to `x_madar_event` and can be set with `ODOO_EVENT_MODEL`.
- Verify the event model fields `x_name`, `x_kind`, `x_reference`, `x_source`, `x_actor`, `x_action`, `x_changed_at`, `x_deleted`, `x_company_id`, `x_payload`, and `x_details`.
- Map warehouse IDs to branch codes in `ODOO_WAREHOUSE_BRANCHES`, for example `{"12":"sa","19":"sy","22":"iq"}`. Map each operational warehouse and technician custody location to its Odoo `stock.location` ID in Mihwar.
- Import the catalog and approve opening stock counts. Verify how Odoo will turn imported events into stock and accounting documents before enabling production posting.

Mihwar saves the movement, stock changes, and outbox entry in one transaction. The outbox retries every two minutes and preserves event order. Retries retain the same external ID. Reversals keep the original reference and receive a new event ID. Installation fees and repair costs are sent in minor currency units with their currency code.

## 🧾 Reconcile Salla orders

Import orders manually in Settings, one store at a time. Use one line per order in the format `order_number,YYYY-MM-DD,1`. Use `1` for orders that need installation and `0` for other orders.

The installation report matches active installations against the imported orders. Records entered with a phone number only appear in the manual reconciliation list.
