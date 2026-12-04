# Builtyful website

Node.js website with an owner admin. Visitors see the shop pages. The owner logs in at `/admin` to add products, upload photos and write Journal posts. There is no payment gateway: orders will use an invoice and bank transfer (the next step).

## Run it on your computer

You need Node.js 22.13 or newer (Node 22 is the one this was tested on).

```bash
npm install
cp .env.example .env        # then open .env if you want to change anything
npm run create-admin        # asks for the owner's email and password
npm run seed                # optional: adds the starting products and journal posts
npm run dev                 # opens at http://localhost:3000
```

The owner logs in at `http://localhost:3000/admin`.

Put your photos in `public/pictures` (the file names are listed in `public/pictures/README.md`).

## Check that everything works

```bash
npm test
```

This runs about 200 checks (pages, login, uploads, security, cart, checkout, invoices, stock) on a throwaway database. It never touches your real data.

## Where things are

```
server.js                 starts the website
src/routes/public.js      pages visitors see
src/routes/admin.js       the owner's admin
src/auth.js               login, sessions, security token
src/uploads.js            photo upload and clean-up
src/db.js                 the database tables
views/                    page templates (header and footer are written once, in views/partials)
public/css, public/js     styles and scripts
public/pictures           logo and brand photos (you add these)
public/uploads            photos the owner uploads (not stored in git)
data/                     the database file (not stored in git)
scripts/                  create-admin, seed, smoke test
```

## Going live (outline)

1. Get a small Linux server (VPS) with Node.js 22.13 or newer.
2. Copy the project there, run `npm ci --omit=dev`, create `.env` with `NODE_ENV=production` and `TRUST_PROXY=1`, then run `npm run create-admin` and `npm run seed`.
3. Keep it running with `systemd` or `pm2`, and put nginx (or Caddy) in front of it with HTTPS (Let's Encrypt).
4. Point the domain's DNS at the server.
5. **Back up the `data/` folder and the `public/uploads/` folder every day.** They hold everything the owner has added.

## How buying works (no payment gateway)

1. A customer opens a product, picks a size and adds it to the cart. No account is needed.
2. At checkout they enter name, phone, address (email is optional). They see their **invoice as a pop-up** with your bank details, the amount, and a reference like `BF-7K3Q9X` to use as the transfer narration.
3. The invoice has a **Confirm payment on Instagram** button that opens a message to your account, and an "I have made the transfer" button. A copy is emailed to them if they gave an email and email is set up.
4. You open **Admin → Orders**, check your own bank app for the money and the reference, then click **Mark as paid**. Then **Mark as shipped** and **Delivered**.
5. Stock is set aside when the order is placed. If it is not paid within the deadline (24 hours by default) the order expires and the stock goes back. You can reopen an expired order if the customer pays late.

**Before the first order:** open **Admin → Settings** and save your bank details and Instagram name. Checkout stays closed until the bank details are saved. For every product, set a price and a stock number (and sizes for shoes, sandals and belts).

Never mark an order paid from a screenshot. Only the bank app counts.

**Track an order:** customers can use `/track` with their reference and phone number. **Customer list:** Admin → Orders → Download customer list (CSV). The "OK to send news" column shows who ticked the box.

Cookies used: `bf_cart` (the cart), `bf_csrf` (form security), and `bf_cust` only if the customer ticks "remember my details". Mention them in your Privacy page.

## Paystack (card, bank and USSD payments)

Bank transfer still works as before. When Paystack is switched on, every invoice also gets a **Pay now** button.

**How it works**
1. The customer taps **Pay now**. The server asks Paystack to start a payment for the saved order total (in kobo) and sends the customer to Paystack's own payment page. Card details never touch this site.
2. When they finish, Paystack sends them back to the invoice. The server then asks Paystack directly whether the payment succeeded and for how much. Only if both match the order is it marked **Paid**. A "success" typed into the address bar does nothing.
3. As a backup, Paystack also sends a signed **webhook** to `/webhooks/paystack`, so an order is still marked paid if the customer closes the page. Both routes are safe to run for the same payment.
4. The owner can also open any order and tap **Check payment on Paystack**.

If money arrives for a wrong amount, or after the order expired and the stock has gone, the order is NOT marked paid. It moves to "Payment reported" with a note starting "PAID ONLINE", and you get an email, so you decide (refund or accept).

**Switch it on**
1. In your Paystack dashboard open **Settings > API Keys & Webhooks**. Copy the **test secret key** (`sk_test_...`).
2. In the server's `.env` file add `PAYSTACK_SECRET_KEY=sk_test_...` and restart the site. The **Pay now** button appears.
3. On the same dashboard page set the **webhook URL** to `https://YOUR-DOMAIN/webhooks/paystack`. If the dashboard shows a webhook signing secret (`whsec_...`), add it as `PAYSTACK_WEBHOOK_SECRET`.
4. Set `SITE_URL=https://YOUR-DOMAIN` in `.env`, so Paystack returns customers to the right address.
5. Test with Paystack's **test cards** (listed in their documentation) and watch the order turn Paid in Admin > Orders.
6. When Paystack has activated your business, replace the test key with the **live secret key** (`sk_live_...`) and restart.

On your own computer the payment and the return trip work, but Paystack cannot reach `localhost`, so the webhook only works once the site is live. The return page confirms the payment anyway.

**Where the code is**
- `src/paystack.js`: talks to Paystack (start a payment, check a payment, check webhook signatures)
- `src/payments.js`: turns a confirmed payment into a paid order and sends the emails
- `src/orders.js` (`markPaidOnline`): the safe, repeatable "mark as paid" step
- `src/routes/shop.js`: the Pay now button and the return page; `src/routes/webhooks.js`: the webhook

Paystack takes its fee from each payment. Check the current fees on Paystack's pricing page.

## Google Analytics (optional)

1. Create a Google Analytics account at analytics.google.com, add a property for the Builtyful domain, and create a **web data stream**. Copy its **Measurement ID** (it starts with `G-`).
2. On the **live server only**, open the `.env` file and add the line `GA_MEASUREMENT_ID=G-YOURIDHERE`, then restart the site. Leave it empty on your own computer so your testing does not count as visits.
3. Visit the live site, then check Google Analytics → Reports → Realtime. You should see yourself.

It is off until you set the ID. The admin pages never load it, and visitors who have "Do Not Track" switched on are not counted. Before switching it on, mention Google Analytics in the Cookies part of the Privacy page.

## Keeping the site fast

- Pages are compressed, and photos below the first screen load only when scrolled to.
- Photos uploaded in the admin are resized and saved as WebP automatically.
- Export your Figma pictures as WebP or JPG, at most 1600 px wide, and keep each one under about 200 KB (squoosh.app does this for free).
- Choose a server close to your customers, and consider Cloudflare (free plan) in front of the site.
- Measure on the live site with pagespeed.web.dev, using the Mobile result.

## Security notes

- The owner password is stored hashed (scrypt). Sessions live in the database and the cookie is HttpOnly.
- Every admin form carries a security token, and login is limited to 10 wrong tries per 15 minutes.
- Uploaded photos are checked and re-saved as clean WebP files. Anything that is not a real photo is rejected.
- Post and product text is escaped, so nobody can inject HTML or scripts.
- Keep Node.js and the packages updated (`npm audit`, `npm update`).

## Still to build

1. Stock per size (stock is one number per product for now).
2. Contact page: read the WhatsApp and Instagram details from Settings instead of the placeholders.
3. Printable invoices and a receipt email when an order is marked paid or shipped.
#   B u i l t y f u l - W e b s i t e  
 