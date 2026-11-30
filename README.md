# CafeConnect

CafeConnect is a single-cafeteria self-service and order management application. Customers browse the menu, customize orders and track pickup. Staff manage the order queue and lost-and-found reports. Administrators maintain the menu and review sales.

## Run locally

1. Install Node.js 18 or newer.
2. Open a terminal in the `app` folder and run `npm start`.
3. Open [http://127.0.0.1:3000](http://127.0.0.1:3000) in a browser.

No package installation or separate database is required. The server listens only on the computer running it. Run one server process per data file.

| Role | Local demo password |
| --- | --- |
| Cafeteria staff | `CafeStaff2026!` |
| Administrator | `CafeAdmin2026!` |

Use the `STAFF_PASSWORD` and `ADMIN_PASSWORD` environment variables to replace the demo passwords. `PORT` overrides the default port. `DATA_FILE` selects an alternate data file. The app creates `data/cafeconnect.json` on first run with a sample menu and empty order and report lists.

## Try the workflows

- **Customer:** Add menu items, adjust quantities, enter optional per-item instructions and review the total. Confirm and keep the tracking code displayed on the tracking page. Pay and collect at the counter.
- **Staff:** Open **Staff & admin** and sign in as cafeteria staff. Advance the order through **Received → Preparing → Ready → Completed**. Complete it after payment and pickup. Keep the tracking page open in another tab to see status changes.
- **Lost and found:** Post an item found or lost in the cafeteria. Bring a found item to the counter or talk to staff to reclaim it. Staff can resolve a report to remove it from the public list.
- **Administrator:** Sign out of the staff role and sign in as administrator. Add or edit prices and availability. Review order counts by status, completed sales and items sold. Menu changes take effect for new orders.

Run `npm test` to check order validation, duplicate checkout, role restrictions, tracking, lost and found, reporting and data persistence after restart.
