# Smash Burger Afogados

Static Vite + React + TypeScript app for GitHub Pages. The splash leads straight into the menu. Customer registration stays available from the account button. The interface is in Portuguese.

The original mark is `public/logo.jpg`. The interface uses `public/logo.png`, the same drawing with the flat background removed.

Pages URL (after merge and the Pages source is GitHub Actions):

https://smashburguerafogados-ops.github.io/smashburguerafogados-app/

## Scripts

```bash
npm install
npm test                # Windows: runs Vitest from "C:\" (upper case). A lower-case "c:\" folder breaks every test file
npm run demo:mesa       # table app + admin panel with sample data on the Firebase emulators (needs Java 21)
npm run dev
npm run build
npm run check:identity
```

Dev server: http://127.0.0.1:5173/smashburguerafogados-app/

The Firebase web config in `.env.development` and `.env.production` is the public client config. It is not a server secret. Do not add private keys or a service account to those files.

## Sign-in: WhatsApp + senha

Register and login both ask for **WhatsApp** and **senha**. There is no separate passwordless flow.

Firebase Auth is email/password. The email is synthetic and is not shown on the form:

`{whatsappNormalizado}@customers.smashburguerafogados.app`

Normalization, digits only:

- National number with DDD, 10 or 11 digits, gains the country code `55`.
- A number that already starts with `55` and has 12 or 13 digits stays as it is.
- `(87) 98888-7777` and `+55 87 98888-7777` both become `5587988887777@customers.smashburguerafogados.app`.

The senha is the Firebase password (minimum 6 characters). It is stored by Firebase Auth, not in the Firestore document, not in `localStorage`, and not in `sessionStorage`. The session uses Firebase local persistence, so a refresh keeps the person signed in. The next visit loads `users/{uid}`.

On register the app creates the Auth user and the document `users/{uid}` with `uid`, `nome`, `whatsapp`, `address`, and `role: "customer"`.

Address: the CEP is looked up at `https://viacep.com.br/ws/{cep}/json/`. When it exists, street, neighborhood, and city are filled and número is still required. Ponto de referência is optional. When it does not exist, endereço, número, bairro, and cidade are typed. Referência stays optional.

## Admin

Admin is not a password in this repo. There is no admin password and no hidden login string in the source.

Admin is a Firebase Auth user whose `users/{uid}` document has `role: "admin"`. The route `/admin` shows the order board only for that role. Anyone else sees "Acesso restrito".

On the menu, a long press on the logo opens just two fields, e-mail and senha, and an Entrar button. It does not use the customer WhatsApp form, and the password is not stored in this repo. A customer who tries it stays on the cardápio.

Jameson: create that user in the Firebase console. Do not put the password in the repository or in chat.

1. Authentication → Add user.
2. Email: the synthetic address for the WhatsApp he will type in the app, using the rule above.
3. Password: one he chooses and keeps outside the repo.
4. Copy the UID.
5. Firestore → collection `users` → document ID = that UID.
6. Fields: `uid` (string, same UID) and `role` (string) `admin`.

Do not register that WhatsApp through the app. The app always writes `role: "customer"`, and `firestore.rules` reject any other role on create. The console bypasses those rules.

The same rules only allow a signed-in user to read and write `users/{their uid}`. The admin screen does not list customers.

## Horário automático

The shop opens and closes by itself from a weekly schedule, always in `America/Recife` time (UTC-3, no daylight saving), whatever the time zone of the customer's phone.

Default: open Monday and Tuesday 16:00 to 23:00, closed all day Wednesday, open Thursday to Sunday 16:00 to 23:00. 16:00 is already open, 23:00 is already closed.

- The schedule lives in `settings/shop.schedule` (`mon`..`sun`, each `{ open, from, to }`, minutes after midnight). Without it the app and `firestore.rules` use the default above. The admin edits it in the side menu, Funcionamento.
- Customers see when the shop opens again ("Abrimos hoje às 16h", "Abrimos amanhã às 16h", "Fechado às quartas. Abrimos quinta às 16h"). The open page re-checks at the next opening or closing time and when the tab comes back to the front, with no reload.
- Precedence: (1) outside the schedule the shop is always closed, nobody can force it open; (2) inside it the shop is open unless the admin turned the Online switch off; (3) that manual close lasts only until the end of that day's opening window (or the one that starts later the same day), then the schedule takes over. A close saved by an older version without a time stays until the admin turns the switch on. The manual close uses the admin's own message ("Mensagem de fechado").
- Orders cannot be placed while closed: the cart button is disabled and the send is re-checked at the moment of the click. `firestore.rules` also denies creating an order outside the schedule, using the server clock (the manual switch is checked only by the app). Publish the rules again after this change.
- Limits: the screen relies on the phone's clock, so a wrong clock can show the wrong state until the rules (server clock) refuse the order. The manual switch is not enforced by the rules.

## Firebase console, still required

1. Authentication → Sign-in method → enable **Email/Password**.
2. Authentication → Settings → Authorized domains → add `smashburguerafogados-ops.github.io`. `localhost` is already there for dev.
3. Create the Firestore database if it does not exist.
4. Publish `firestore.rules` (Firestore → Rules, or `firebase deploy --only firestore:rules` from this folder). Until this is published, customer profiles cannot be saved under the locked rules, and a database left in test mode is open.
5. Create the admin user as described above.
6. GitHub → Settings → Pages → Build and deployment → Source: **GitHub Actions**. The workflow `.github/workflows/pages.yml` builds and deploys on push to `main`. It does not print config values.

## Connection check

`npm run check:firebase` is a one-time dev script. It writes a document in `connection_tests` and deletes it. It is not part of the UI.

Create the Firestore database first. Then run the script once, while the database is still open, and only after that publish `firestore.rules`. After the rules are published, `connection_tests` is denied and the script fails with `permission-denied`. That failure is the locked state. Do not reopen the collection.

As of this stage, the Firestore API was not enabled on `smashburguerafogados-ae50a`, so the write could not be completed from here. The script reports that case instead of treating it as a rules lock.

## Menu

After the splash the cardápio is open. There is no login wall. Every screen sits on one near-black griddle (`src/components/Griddle.tsx`) with a slow gold glow and faint embers only at the edges. Item rows and the floating bar stay on solid dark surfaces so the type stays readable. Category chips filter the list; there is no "Geral" chip. Tapping the active chip returns to every item, and the choice is kept in `sessionStorage` (`smash.category`). Search filters on every typed letter and ignores case and accents (`Smash`, `smash` and `SMASH` match the same items; `rustica` finds `rústica`). A sold-out state, item notes, and the cart are on the same screen.

Categories marked **destaque** sort first, their products are listed first, and their chip border pulses slowly in gold and orange.

## Opening the app

The customer id is the Firebase uid used for `users/{uid}` when their data was saved. It is also kept in `localStorage` (`smash.customerId`) and cleared on sign-out. On open, the splash stays until that customer's profile and order history have loaded from Firestore. A visitor without a saved customer sees only the normal splash. If Firestore never answers (offline), the splash gives up after 15 seconds and the history shows an error.

## Carrinho

Adding a product updates the count and total on the bar immediately. The cart lists each item with its price and the total. Below that the customer must pick Pix, Cartão or Dinheiro. A red line says the payment is made to the delivery person.

With Dinheiro the customer answers "Precisa de troco?". Não enables **Fazer Pedido**. Sim shows a numeric-only field for the cash in hand, in whole reais. As they type, the change (cash minus total) is shown, and Fazer Pedido stays disabled until the cash is greater than the total. A visitor who is not signed in is sent to Conta instead.

A signed-in customer missing a name, phone or address gets **Dados para entrega** before the order is placed, not the Conta sheet. Nome is required. Telefone shows the prefix `87 9`; they type the rest, and the app stores one full number (prefix plus what they typed, with country code 55) on `users/{uid}.whatsapp` and on the order. CEP is looked up at ViaCEP. A match fills endereço, bairro and cidade, and número is still required. A miss leaves those fields empty and required. Ponto de referência stays optional. The saved profile is the one copied onto the order.

The order is saved in Firestore `orders` with the customer id, name, WhatsApp, address, items, total, payment and troco, and `status: "novo"`.

## Meus pedidos

The bottom pill's page icon opens Meus pedidos. The cardápio has no hamburger. Cards update in realtime. An accepted order turns blue. A refused or cancelled order keeps its reason. When the order is out for delivery, the customer taps **Pedido recebido** to mark it finished.

## Painel de pedidos

Three columns: **Novos**, **Em Andamento** and **Finalizados**. Clicking a column filters the list. The Novos title blinks when a new order arrives through Firestore realtime and stops when Novos is opened. Clicking an order opens everything the customer entered.

- Novos: **Aceitar** sends the customer a WhatsApp that the order was accepted and moves it to Em Andamento. **Recusar** asks for a reason, sends it on WhatsApp and keeps it on the order.
- Em Andamento: **Enviar pedido** sends a WhatsApp with the product photo link, product name, Smash Burger, total, payment, address and that the delivery is on the way. **Cancelar** asks for a reason and sends it on WhatsApp. A sent order can also be closed with **Concluir**.

## Criar Produto

The three-line menu is only on the admin screen. It opens Criar Produto: nome, foto (Câmera or Galeria), categoria, valor, descrição and adicionais (for example molho). The category select lists existing categories, can create one (with a destaque tag) and can delete or re-tag the selected one. Products and categories are saved in Firestore.

Firebase Storage is not enabled on this project, so the photo is resized to a JPEG of at most 640 px and saved on the product document. WhatsApp links can only carry text, so the delivery message links the photo: the public image file for the built-in items, or `…/smashburguerafogados-app/?produto={id}`, which opens that product with its photo, for uploaded photos.

The sample cardápio in `src/data/catalog.ts` is a test fixture. The customer menu waits for Firestore and does not flash those sample categories. It then follows creates, edits and deletes without a reload. Prices in Firestore are reais (a number such as `28`). Public reads use `where('available', '==', true)`, so sold-out products stay hidden from customers once the rules are published.

## Bottom bar

A floating pill sits above the bottom edge: Meus pedidos (a page icon), Conta, Carrinho and WhatsApp. A short vertical line sits between each item and stays clear of the pill's top and bottom. The active item is a gold pill with its short label. The other items are icons. The cart always shows the count and the total.

The WhatsApp button asks "Deseja falar com o Atendimento da Smash Burger?". Sim opens WhatsApp with the registered customer name in the message. Não closes the question.

`BUSINESS_WHATSAPP` in `src/lib/whatsapp.ts` is `558796619629` (+55 87 9661-9629). Customers write to that number, and the admin sends from that WhatsApp account. It is not a secret.

## WhatsApp

iPhone keeps a `wa.me/{number}?text=` link, which opens the app directly. Android uses `whatsapp://send?phone=&text=` so Chrome does not stop on the WhatsApp web page first. All builders live in `src/lib/whatsapp.ts`. The text is normalized and broken characters, joiners and variation selectors are removed before sending. Each customer message uses only single code point emoji with default emoji presentation (👋 ✅ ❌ 🔥 🍔 🛵 📍 💰 💵 📸 📝 💬 🙏 📦), which render the same way on iPhone and Android. WhatsApp opens inside the click, before the Firestore update, so mobile browsers do not block it.

## Fire

The splash background is `public/fire.mp4` (958,356 bytes, about 936 KB), a 4.5 second silent H.264 loop at 640×854. The player runs it at a quarter of normal speed (`playbackRate` 0.25) so the flame stays calm. `public/fire-poster.jpg` (23,387 bytes) is the still frame used before playback and when reduced motion is on.

Source: Cary Bass, File:Fire.ogv, own work, 3 March 2007, Wikimedia Commons.
https://commons.wikimedia.org/wiki/File:Fire.ogv

License: public domain (`{{PD-self}}`). The copyright holder released the work into the public domain worldwide and, where that is not legally possible, granted use for any purpose without conditions unless the law requires them. Audio was removed. The file is committed in this repo; the page does not hotlink Commons. See `public/fire-license.txt`.

## Rules to publish

`firestore.rules` still locks each customer to `users/{their uid}` and denies `connection_tests`. It allows anyone to read `categories`, and to read `products` only when `available == true` (an admin may read the rest). Writes to those two collections require `users/{uid}.role == 'admin'`.

`orders`: a signed-in customer may create an order only for their own uid with `status: "novo"`, read only their own orders, and change only `status` from `enviado` to `finalizado`. An admin reads and updates every order.

Publish the file before expecting the live menu, orders and the board to work. The admin board listens to the whole `orders` collection. That read is its own rule in `firestore.rules`; until this file is published in the Firebase console, the board shows "Não foi possível carregar os pedidos." The sample cardápio remains if the catalog read fails.

## App de mesa (QR Code do salão)

A second app, separate from delivery, for orders at the table. Same Firebase project, its own collections (`tableConfig`, `tableSessions`, `tabs`, `tabCodes`, `tables`, `tableOrders`), its own build and its own Firebase Hosting site (target `mesa`, default site `smashburguerafogados-mesa`). Delivery has no link to it.

```bash
npm run dev:mesa       # http://127.0.0.1:5174/ (customer) and /admin (panel)
npm run build:mesa     # dist-mesa/
npm run test:rules     # firestore.rules on the Firestore emulator (needs Java 21)
```

Any table QR opens the app (`/?m=<table>`; the old `t=<token>` is no longer checked, so QRs already stuck on the tables keep working). The customer scans it, types a name (anonymous login) and takes the lowest free table or joins the queue. Each phone may order for 30 minutes from its scan, timed by the server clock in the rules. A table that never ordered is released 30 minutes after sitting. Others join an occupied table by typing the name of its first client (accents and capitals do not matter, 3 tries every 3 hours), or with the table's 4-digit code that the employee or admin reads out. The panel at `/admin` (same admin login) sets the open tables, prints the QR sheet, accepts orders, answers bill requests and closes the atendimento, which goes to `faturamento` with `origem: 'mesa'`.

Anonymous logins cannot read or write any delivery collection.

The workflow `.github/workflows/mesa.yml` builds the app and runs the rules on the emulator. It deploys only on `main` once the `FIREBASE_SERVICE_ACCOUNT_MESA` secret exists. The repository variable `MESA_SITE_ID` overrides the site id.

Local run against the emulators: `VITE_MESA_EMULATOR=1 npm run dev:mesa` with the auth (9099) and Firestore (8080) emulators started.
