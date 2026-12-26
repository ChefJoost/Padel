# PadelPotje — Claude-instructies

## Git-workflow
- Werk en commit **direct op `main`**. Geen feature-branches, geen pull requests.
- Push na elke logische reeks wijzigingen: `git push origin main`.
- Railway deployt automatisch zodra main bijgewerkt is.

## Stack
- **Backend**: Node.js + Express, SQLite via `better-sqlite3`
- **Frontend**: vanilla JS SPA (`public/index.html` + `public/js/app.js`), CSS in `public/css/style.css`
- **Sessies**: `express-session` + `connect-sqlite3`
- **Pushberichten**: Web Push via `src/push.js`

## Versiebeheer frontend
- Bump `?v=N` in `index.html` bij elke wijziging aan `style.css` of `app.js` zodat de browser de cache doorbreekt.

## Taal
- Alle UI-teksten, comments en foutmeldingen zijn **Nederlands**.

## Design-principes (unslop)
- Geen emoji in interface-elementen of push-notificatietitels.
- Geen uppercase + letter-spacing op sectie-headers.
- Vlak donkergroen (`#162e1e`) als auth-achtergrond — geen gradient.
- Initialen-cirkel als avatar-fallback voor gebruikers zonder foto.
