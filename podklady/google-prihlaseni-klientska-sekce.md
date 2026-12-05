# Přihlášení přes Google do klientské sekce – postup

Stránka: https://leadershiprestart.cz/klientska-sekce
Přihlášení je **nepovinné**. Bez něj stránka funguje jako dřív (ruční výběr programu).
Dokud web nemá `GOOGLE_CLIENT_ID`, tlačítko se vůbec neukáže.

## 1. Google Cloud Console (Denis, cca 5 minut)

Doporučuju **samostatný projekt**, ne OAuth klienta Velínu. Klient Velínu žádá přístup ke Gmailu a kalendáři a čeká na ověření aplikace. Tenhle bude žádat jen jméno a e-mail, takže ověření nepotřebuje a může jít hned ostře.

1. https://console.cloud.google.com → nahoře výběr projektu → **Nový projekt**
   - Název: `Leadership Restart – klientská sekce`
2. Menu → **Google Auth Platform** (dřív „OAuth consent screen“) → **Začít / Get started**
   - Název aplikace: `Leadership Restart`
   - E-mail podpory: `podpora@leadershiprestart.cz` (nebo denis@)
   - Publikum (Audience): **Externí / External**
   - Kontaktní e-mail vývojáře: denis@leadershiprestart.cz
3. **Branding** (Značka)
   - Domovská stránka: `https://leadershiprestart.cz`
   - Zásady ochrany osobních údajů: `https://leadershiprestart.cz/gdpr.html`
   - Autorizované domény: `leadershiprestart.cz`
   - Logo nenahrávej. S logem by Google chtěl ověření značky, bez něj se přihlášení ukáže hned.
4. **Data access** (Přístup k datům / Scopes): **nic nepřidávej**. Stačí výchozí `openid`, `email` a `profile`.
5. **Audience** → Stav publikování → **Publikovat aplikaci** (In production).
   V režimu Testing by se mohli přihlásit jen ručně přidaní testeři.
6. **Clients** (Klienti) → **Vytvořit klienta**
   - Typ: **Webová aplikace**
   - Název: `Klientská sekce – web`
   - **Autorizované zdroje JavaScriptu** (Authorized JavaScript origins):
     - `https://leadershiprestart.cz`
     - `https://www.leadershiprestart.cz`
     - `http://localhost`
     - `http://localhost:4631` (lokální test)
   - Autorizované URI přesměrování: **nevyplňuj**. Přihlášení běží přes okno Googlu, ne přes přesměrování.
7. Zkopíruj **Client ID** (končí na `.apps.googleusercontent.com`) a pošli ho Claudovi.
   Client secret není potřeba a nikam ho neposílej.

## 2. Co se pak nastaví (Claude, po souhlasu Denise)

**Velín** (repo velin, větev `feat/klientska-sekce-api`):
- PR → CI → kontrola druhým agentem (nová veřejná cesta `/api/public/klient/:folder`) → merge → nasazení z CI
- tajemství: `npx wrangler secret put KLIENT_SEKCE_KEY_fo_lr` (náhodný řetězec, stejný jako `VELIN_KLIENT_KEY` webu)
- beta funkce `klientska_sekce`: běží jen v projektech v kanálu beta (LR) a jen tam, kde je nastavený klíč

**Web** (tohle repo):
- `wrangler.jsonc` → `vars.GOOGLE_CLIENT_ID` = Client ID z bodu 7 (je veřejné)
- `npx wrangler secret put KLIENT_SESSION_SECRET` (náhodný řetězec, podepisuje cookie přihlášení)
- `npx wrangler secret put VELIN_KLIENT_KEY` (stejný jako ve Velínu)
- **POZOR při nasazení:** `npm run deploy` nasadí celý `public/` a worker z checkoutu, ze kterého se pouští. V hlavním checkoutu jsou nasazené, ale necommitnuté změny (routy `/schuzka*` ve `worker/src/forms.js`, stránka klientské sekce aj.). Nasazení z checkoutu bez nich by je z webu smazalo. Proto nejdřív sloučit tyhle změny do `main`, teprve pak nasazovat.

## 3. Odkud se berou čísla

- **Program:** nákup klienta ve Velínu (Fakturace → Nákupy). Mapování na hovory je v objektu `KALENDAR.programy` ve stránce (`velin.produkty` / `velin.kategorie`).
- **Počet konzultací v programu:** Časová osa → Nastavení (počet sezení podle produktu). Když se s klientem dohodne jiný počet, přepíše se u konkrétního nákupu (Časová osa → program → počet sezení).
- **Proběhlé a naplánované konzultace:**
  - potvrzené rezervace klienta ve Velínu (/schuzka-denis, -ivet, -mirek, onboarding…) od začátku programu
  - ručně zapsaná sezení v Časové ose (koučink domluvený mimo rezervace)
  - volitelně události z Google Kalendářů týmu přidaných v Časové ose; počítají se jen individuální události, kde je hostem jen tenhle klient, skupinové hovory ne
- **S kým:** hostitel rezervace, jinak rezervační stránka („Schůzka s Ivet“), u kalendáře jeho majitel, u ručního zápisu člověk, který sezení zapsal.
- **Swipescale se nepoužívá** (rozhodnutí Denise 5. 12. 2026). Koučinky domluvené přes Swipescale je potřeba zapsat ručně do Časové osy, nebo počkat na přechod rezervací na Velín.

## 4. Bezpečnost a soukromí

- Google vrací jen jméno a ověřený e-mail. Web ověří podpis tokenu proti klíčům Googlu a zkontroluje, že token patří našemu Client ID.
- Přihlášení drží HttpOnly cookie na 60 dní (jen cesta `/api/klient`). Nic dalšího se neukládá.
- Velín vrací jen data daného e-mailu: křestní jméno, program, počty a termíny konzultací s odkazem na Meet. Žádné platby, poznámky ani telefon.
- Když e-mail v evidenci není, stránka ukáže přátelskou hlášku, klienta odhlásí a dál funguje bez přihlášení.
- **Doplnit do /gdpr.html** větu o přihlášení přes Google (zpracování e-mailu kvůli zobrazení programu a konzultací).
