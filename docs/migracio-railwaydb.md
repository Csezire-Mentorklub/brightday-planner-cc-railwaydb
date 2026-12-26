# Migrációs terv: Railway, adatbázissal együtt

Cél: az alkalmazás **és** az adatbázis is a Railway-en fut. Az alkalmazás
Bunnal megy, az adatbázist és a bejelentkezést egy Railway-en futó, saját
üzemeltetésű Supabase adja. A hosztolt Supabase-projektre
(`ggsibgcxpahrumoaietp`) és a Lovable-re ez a változat nem támaszkodik.

Tesztváltozat: `brightday-planner-cc-railwaydb` repó. Kiinduló állapot: a
`brightday-planner-cc` `main` ága, 2026-12-25.

> **Megvalósítva a B) változattal** (sima Railway Postgres, Better Auth), lásd a
> [Mi történt ténylegesen](#mi-történt-ténylegesen) részt a végén. Az A) változat
> leírása tervként maradt itt.

Az alkalmazásoldali munka ugyanaz, mint a
[Railway-tervben](migracio-railway.md) (Bun-szerver, i18n javítás,
healthcheck, e-mail, ütemezés). Ez a terv csak az adatbázisra vonatkozó
eltéréseket részletezi.

---

## Melyik adatbázis-megoldás?

Az alkalmazás sok mindenre a Supabase-t használja. Egy sima Postgres ezeket
nem adja meg:

- **Bejelentkezés:** Supabase Auth (GoTrue). E-mail + jelszó, Google-belépés,
  megerősítő és jelszó-visszaállító levelek.
- **Adatelérés a böngészőből:** a `supabase-js` a PostgREST-en keresztül éri
  el az adatbázist. A felhasználók elkülönítését a sorszintű szabályok (RLS)
  végzik `auth.uid()`-del.
- **Valós idejű frissítés:** a `src/routes/_authenticated/route.tsx`
  Realtime-csatornán figyeli a tervezett blokkok változását.
- **Adatbázis-függvények:** pl. `advance_recurring_task` és `handle_new_user`
  (az `auth.users` triggerje).

| Megoldás | Kódváltozás | Üzemeltetés | Javaslat |
| --- | --- | --- | --- |
| **A) Saját üzemeltetésű Supabase a Railway-en** (közösségi sablon: Postgres, GoTrue, PostgREST, Realtime, Kong, Studio) | Szinte semmi: ugyanaz a `supabase-js`, ugyanazok a migrációk | Több szolgáltatás, frissítéseket neked kell vinni | **Ezt javaslom** |
| **B) Sima Railway Postgres** | Nagy átírás: saját bejelentkezés (pl. Better Auth), saját szerveres adatréteg az RLS és a PostgREST helyett, Realtime helyett más megoldás | Egy szolgáltatás | Külön projekt, tesztre túl nagy |

A terv további része az **A) változatot** írja le.

---

## 0. Döntések a munka előtt

1. **Költség:**
   - A Supabase-sablon kb. 6–10 szolgáltatás, állandóan futó konténerekkel.
   - Ez várhatóan túllépi a Hobby-csomag 5 dolláros havi kreditjét. A pontos
     összeget nem becsültem meg, az első napok után a Railway Usage oldalán
     látszik.
   - A 30 napos próba kreditje gyorsan elfogyhat.
2. **Sablon:** a Railway Supabase-sablonjai közösségiek, nem a Supabase
   hivatalos kiadásai. Telepítés előtt nézd meg, melyik verziókat rögzítik
   (pl. PostgREST, GoTrue), és hogy melyik szolgáltatás kap nyilvános címet.
3. **Adatok:** átviszed-e a 2 meglévő felhasználót és adataikat a hosztolt
   Supabase-ből, vagy tiszta lappal indulsz (4. lépés).
4. **E-mail-szolgáltató:** saját üzemeltetésnél kötelező. A GoTrue-nak SMTP
   kell a megerősítő és jelszó-visszaállító levelekhez. Pl. Resend SMTP-vel,
   ugyanaz, mint a napi e-mailnél.
5. **Google Naptár:** saját OAuth-tal megtartod, vagy kiveszed. Itt az
   adatbázis saját, így kivétel esetén a Google-táblák is törölhetők.

---

## 1. Supabase telepítése a Railway-en

1. Ugyanabba a Railway-projektbe, ahol az alkalmazás fut: Supabase-sablon
   (railway.com/new/template/supabase vagy egy hasonló „self-hosted”
   sablon). A szolgáltatások a privát hálózaton (`*.railway.internal`) érik
   el egymást.
2. **Szolgáltatások:**
   - **Kell:** Postgres (a `supabase/postgres` image), GoTrue (Auth),
     PostgREST, Realtime, Kong (API-kapu).
   - **Nem kell:** Storage, imgproxy, Edge Runtime. Az alkalmazás nem használ
     fájltárolást, ezek elhagyhatók, ha a sablon engedi.
   - **Studio:** opcionális. Ha marad, **ne kapjon nyilvános címet**, mert
     teljes hozzáférést ad az adatbázishoz. Privát hálózaton vagy ideiglenesen,
     IP-korláttal használd.
3. **Nyilvános cím:** csak a Kong kap (`https://<supabase>.up.railway.app`).
   Ez lesz a böngésző `VITE_SUPABASE_URL`-je.
4. **Kulcsok:** egy közös `JWT_SECRET`, ebből aláírt `ANON_KEY` és
   `SERVICE_ROLE_KEY` (a Supabase self-hosting útmutatója szerint
   generálva). Minden Supabase-szolgáltatásnak ugyanazt kell kapnia. Eltérés
   esetén a bejelentkezés csendben hibázik.
5. **Kötetek és mentés:** a Postgres adatai egy Railway-kötetben (volume)
   vannak. Mentést magadnak kell beállítani, pl. naponta futó `pg_dump` cron
   szolgáltatással egy tárolóba, vagy a Railway saját kötetmentéseivel, ha
   a csomagod tartalmazza.

---

## 2. Bejelentkezés beállítása (GoTrue változói)

A hosztolt Supabase-ben eddig a felületen beállított értékek most a GoTrue
szolgáltatás környezeti változói lesznek. A pontos nevek a sablontól függnek;
a GoTrue saját nevei:

| Beállítás | GoTrue-változó |
| --- | --- |
| Site URL | `GOTRUE_SITE_URL=https://<app-cím>` |
| Redirect URLs | `GOTRUE_URI_ALLOW_LIST=https://<app-cím>/**,http://localhost:8080/**` |
| Automatikus megerősítés kikapcsolva | `GOTRUE_MAILER_AUTOCONFIRM=false` |
| SMTP | `GOTRUE_SMTP_HOST`, `_PORT`, `_USER`, `_PASS`, `GOTRUE_SMTP_ADMIN_EMAIL` |
| Google-belépés | `GOTRUE_EXTERNAL_GOOGLE_ENABLED=true`, `_CLIENT_ID`, `_SECRET`, `_REDIRECT_URI=https://<supabase>/auth/v1/callback` |
| Jelszószabály | `GOTRUE_PASSWORD_MIN_LENGTH`, `GOTRUE_PASSWORD_REQUIRED_CHARACTERS` |

- A `c87882c` commit („Require stronger passwords”) jelszószabályát a
  hosztolt projektben a felületen állítottad be. Ugyanazt kell itt
  megadni.
- A kiszivárgott jelszavak ellenőrzése az alkalmazásban fut (`pwned.ts`), az
  marad.
- A Google Cloud Console-ban a Google-belépés OAuth-kliensébe fel kell venni
  az új visszatérési címet (`https://<supabase>/auth/v1/callback`) és az
  alkalmazás címét.
- Egyes sablonok gyárilag automatikus megerősítéssel indulnak. Ilyenkor bárki
  megerősítés nélkül regisztrálhat. Élesítés előtt kapcsold ki.

---

## 3. Séma felvitele

1. A `drizzle/migrations/0000`–`0010` migrációk sorban, a Postgres
   kapcsolati címével (`DATABASE_URL`):
   - vagy `railway run` / a Postgres ideiglenes nyilvános TCP-proxyja
     mögül, `psql`-lel;
   - vagy a `drizzle-kit migrate` paranccsal az alkalmazás pre-deploy
     lépéseként.
2. **Ellenőrizendő:** a `0009_restrict_rls_auto_enable.sql` a hosztolt
   Supabase saját `rls_auto_enable()` függvényére vonatkozik. A migráció
   feltételes, ezért ha a függvény nincs meg, nem hibázik. Ugyanígy át kell
   nézni a `0007`/`0008` GRANT/REVOKE utasításait az `anon` és
   `authenticated` szerepkörökre. A self-hosted Postgresben ezek a szerepkörök
   megvannak.
3. A `pg_cron` és a `pg_net` a `supabase/postgres` image-ben elérhető
   bővítmény. Telepítés után ellenőrizni kell
   (`select * from pg_available_extensions`).
4. Típusok újragenerálása: `supabase gen types typescript --db-url <DATABASE_URL>`
   → `src/integrations/supabase/types.ts`.
5. **A Supabase MCP-kapcsolat ehhez a projekthez nem használható**, mert az
   csak a hosztolt Supabase-t éri el. A séma-ellenőrzés itt `psql`-lel vagy a
   Studióval megy.

---

## 4. Adatok átvitele (ha kell)

1. Kapcsolati cím a hosztolt projektből: Supabase → Project Settings →
   Database → Connection string (ehhez kell az adatbázis jelszava).
2. `pg_dump --data-only`:
   - `auth.users` és `auth.identities` (jelszó-hash-ekkel és a
     Google-identitásokkal);
   - a `public` séma táblái. A sorrendnél figyelni kell a külső kulcsokra,
     vagy `--disable-triggers`-szel kell betölteni, hogy a `handle_new_user`
     ne hozzon létre dupla profilt.
3. Betöltés `psql`-lel a Railway Postgresbe.
4. **Következmény:** a régi bejelentkezések érvényüket vesztik, mert más a
   `JWT_SECRET`. A felhasználóknak újra be kell lépniük, de a jelszavuk
   ugyanaz marad.
5. Az átvitt 2 felhasználó a közös Supabase-ben is megvan. Ha ez a változat
   és egy másik is küld napi levelet, ők dupla levelet kapnak. A napi
   e-mailt csak az egyik változat küldje.

---

## 5. Alkalmazás

Ugyanaz, mint a [Railway-terv](migracio-railway.md) 1., 2., 3., 5. és 7.
lépése. Eltérések:

- **Supabase-címek:**
  - `VITE_SUPABASE_URL` = a Kong nyilvános címe;
  - `SUPABASE_URL` = a Kong privát címe (pl. `http://kong.railway.internal:8000`).
  - A `client.ts` erre fel van készülve: szerveroldalon a `SUPABASE_URL`-re írja
    át a kéréseket, ha eltér a nyilvánostól. Így a szerver a privát hálózaton
    éri el az adatbázist. A `client.server.ts` eleve a `SUPABASE_URL`-t
    használja.
- **Kulcsok:**
  - `VITE_SUPABASE_PUBLISHABLE_KEY` és `SUPABASE_PUBLISHABLE_KEY` = `ANON_KEY`;
  - `SUPABASE_SERVICE_ROLE_KEY` = a saját `SERVICE_ROLE_KEY`.
  - Railway-hivatkozással (`${{supabase.ANON_KEY}}`) egy helyen tarthatók.
- **Biztonsági fejlécek:** a `security-headers.ts` a `SUPABASE_URL`-ből
  számolja a `connect-src`-t. A böngésző viszont a nyilvános címet hívja.
  Ezért a CSP-nek a `VITE_SUPABASE_URL`-t is engednie kell, különben a
  böngésző letiltja a kéréseket. Ez kis kódjavítás, tesztje a
  `security-headers.test.ts`-ben.
- **Ütemezés:** a Railway cron szolgáltatás (javasolt), vagy a saját
  Postgresben futó `pg_cron` + `pg_net`. Ez utóbbi itt nem ütközik más
  változattal, de az átvitt felhasználók miatt lásd a 4.5 pontot.
- **Google Naptár sémája:** ha a Google Naptár kimarad, a táblái itt
  törölhetők (`app_user_connections`, `google_calendar_channels`,
  `time_blocks.google_conflict_at`), egy új számozott migrációval.

---

## 6. `AGENTS.md` frissítése

A Railway-terv 8. lépésén felül:

- **„Database and authentication”:** az adatbázis és a bejelentkezés a
  Railway-en futó saját üzemeltetésű Supabase. A beállításai GoTrue-változók,
  nem egy felület. A sémát `psql`/`drizzle-kit` viszi fel, nem a Supabase
  MCP.
- **Új szabály:** a Studio nem kaphat nyilvános címet. A `JWT_SECRET` és az
  abból készült kulcsok minden Supabase-szolgáltatásban azonosak.
- **Mentés:** hol van, és hogyan lehet visszaállítani.

---

## 7. Tesztelés

1. A Supabase-szolgáltatások elindulnak. A GoTrue és a PostgREST az első
   indításkor újraindulhat, amíg a Postgres felkészül; ez normális.
2. `https://<supabase>/auth/v1/health` és `/rest/v1/` válaszol. A Studio
   kívülről nem érhető el.
3. Az alkalmazásban:
   - regisztráció megerősítő levéllel;
   - belépés jelszóval és Google-lel;
   - jelszó-visszaállítás;
   - feladatok, ismétlődés, értesítések;
   - tervező, valós idejű frissítéssel;
   - fióktörlés.
4. **RLS-próba:** két felhasználóval ellenőrizni, hogy egyik sem látja a
   másik adatait.
5. Mentés és visszaállítás egyszeri kipróbálása egy üres adatbázisba.

---

## Kockázatok

- **Üzemeltetés:** a biztonsági frissítések, a mentés és a felügyelet a tiéd.
  A hosztolt Supabase ezeket eddig elvégezte.
- **Költség:** a több állandóan futó szolgáltatás miatt valószínűleg drágább,
  mint a Railway-változat a közös Supabase-szel.
- **Közösségi sablon:** a verziók és alapbeállítások sablononként eltérnek.
- **Hiányzó hosztolt funkciók:** például a Supabase biztonsági és
  teljesítmény-tanácsadója (advisors), a felületes naplók és a Supabase
  MCP-eléréseit itt nem lehet használni.
- **Adatátvitel:** az `auth` séma belső szerkezete a GoTrue-verziótól függ.
  A hosztolt és a self-hosted GoTrue verziója lehetőleg egyezzen, vagy a
  saját legyen az újabb.

## Javasolt sorrend

1. → 2. → 3. → (4.) → 5. (a Railway-terv lépéseivel) → 6. → 7.

Közvetlenül a `main`-re, kis commitokban, minden commit után zöld tesztekkel.

---

Források (2026-12-25-i állapot):
- [Railway: Supabase saját üzemeltetése](https://railway.com/guides/supabase)
- [Railway: Supabase-sablon](https://railway.com/deploy/supabase-1)
- [Railway: TanStack Start](https://railway.com/guides/tanstack-start)
- [Railway: árak](https://docs.railway.com/pricing/plans)

---

## Mi történt ténylegesen

A döntések (2026-12-25): **B) sima Railway Postgres**; belépés **jelszóval és
Google-lel**; **tiszta lap**, adat nem jön át; a Google Naptár **marad, saját
OAuth-tal**; ütemezés **Railway cron szolgáltatással**; e-mail **Resenddel, a
tesztfeladóval**; helyben **beépített adatbázis** (PGlite); **Hobby** csomag.

Az alkalmazásoldali alap a [Railway-terv](migracio-railway.md) munkája
(Bun-szerver, healthcheck, Resend, leiratkozás, saját Google OAuth, a
`X-Forwarded-Proto`-javítás). Ezt a `brightday-planner-cc-railway` repóból
hoztam át. Erre épült:

- **Adatbázis.** A `drizzle/bootstrap.sql` felépíti a Supabase-től örökölt
  alapokat: a szerepeket (`anon`, `authenticated`, `service_role`), az `auth`
  sémát, az `auth.users` táblát és az `auth.uid()` függvényt. Így a meglévő
  migrációk (0000–0010, 0013) változatlanul lefutnak, a sorszintű szabályokkal
  (RLS) és a jogosultságokkal együtt. A 0011-et és a 0012-t kivettem: ezek csak
  a Supabase `pg_cron` ütemezését állították be. A saját migrációfuttató
  (`bun run migrate`) minden fájlt külön tranzakcióban futtat, és az
  `app_meta.applied_migrations` táblába jegyzi fel.
- **Belépés.** Better Auth lett, az `auth` sémában (0014-es migráció). Van
  e-mail-megerősítés, jelszó-visszaállítás linkkel és Google-belépés.
  Ugyanazok a jelszószabályok érvényesek, a kiszivárgott jelszavakat is
  kiszűri. A Google-lel regisztrált fiók jelszavát e-mailben küldött linkkel
  lehet beállítani; a Supabase-féle megerősítő kódra nincs szükség.
- **Adatelérés.** A böngésző a `supabase-js` helyett szerverfüggvényeket hív
  (`src/lib/todo-data.functions.ts`). Ezek minden bemenetet ellenőriznek, és
  minden lekérdezést `asUser`-rel futtatnak: `authenticated` szerepben, az
  `auth.uid()`-t a felhasználóra állítva. Így az elkülönítést továbbra is az
  adatbázis RLS-szabályai végzik.
- **Élő frissítés.** A Realtime helyére a `/api/live` lépett (server-sent
  events, memóriában). Ehhez **egy példányban** kell futnia a Railway
  szolgáltatásnak.
- **Fióktörlés.** Az `auth.users` sor törlésével minden adat vele megy
  (`ON DELETE CASCADE`).
- **Tesztek.** A `src/test/db-rls.test.ts` minden migrációt lefuttat egy
  memóriában futó PGlite-on, és ellenőrzi az elkülönítést. A
  `src/test/auth.test.ts` a regisztráció, megerősítés, belépés és
  jelszó-visszaállítás útját nézi meg.

### Menet közben kiderült

- A helyi gépen Resend-kulcs nélkül a megerősítő és a jelszó-visszaállító link
  a fejlesztői szerver naplójába kerül (csak helyben, a Railway-en soha).
- Helyben a `http://localhost:8080` címet kell megnyitni, nem a
  `127.0.0.1`-et, mert a belépés a `SITE_URL`-hez (helyben localhost) köti a
  sütit és a megbízható címet.
- A `createServerFn().inputValidator()` elavult, a neve `.validator()` lett.
- Az `src/test/app-routing.test.tsx` már a munka előtt is hibás volt
  (`z.string` undefined), és most is az.
- Az első Railway-telepítésnél a `bun run migrate` elhasalt: a
  `connectPostgres` nem volt exportálva, és a típusellenőrzés nem nézte a
  `scripts/` mappát. Ma már nézi.
- Az első regisztráció a Railway-en hibát adott (`Received an instance of
  Date`). A Drizzle a postgres.js-kapcsolaton változatlanul küldi az
  időbélyegeket, a Better Auth pedig `Date`-et ad; a közvetlen PGlite ezt
  elnyelte. A `timestamptz` oszlop most szöveggé alakítja. Azóta az
  adatbázis-tesztek postgres.js-en át, Postgres-protokollon érik el a PGlite-ot
  (`@electric-sql/pglite-socket`), vagyis ugyanazon az úton, mint a Railway-en.
- A Resend tesztfeladója (`onboarding@resend.dev`) csak a Resend-fiók saját
  címére kézbesít. Mások regisztrációjához saját domaint kell hitelesíteni a
  Resendben, és az `EMAIL_FROM`-ot arra átírni.

- A cron szolgáltatások `CRON_SECRET` hivatkozásában az alkalmazás
  **szolgáltatásának neve** áll, nem a domain eleje. Egy nem létező névre
  mutató hivatkozás üres értéket ad (`JOB_URL and CRON_SECRET must be set`).
  Ezért a hivatkozást a Railway felkínált listájából érdemes választani.
  Egy elírt `JOB_URL` cím esetén a Railway rétege felel: `404 Application
  not found`.

### Az élő beállítás (2026-12-26)

- Railway-projekt a `brightday-planner-cc-railwaydb` repóból, cím:
  `https://brightday-planner-cc-railway-rw.up.railway.app`.
- `Postgres` szolgáltatás; az alkalmazás `DATABASE_URL`-je hivatkozás rá.
- Az alkalmazás szolgáltatása: pre-deploy `bun run migrate`, healthcheck
  `/api/public/health`, 1 példány.
- Két cron szolgáltatás ugyanabból a repóból (`bun run trigger-job`):
  `cron-daily-summary` (`0 * * * *`) és `cron-google-channels`
  (`30 3 * * *`), a `CRON_SECRET` hivatkozással az alkalmazás változójára.
- Saját Google OAuth-kliens (`brightday-railwaydb`) a belépéshez és a
  naptárhoz, a fenti cím és a localhost visszatérési címeivel.
- Resend: saját API-kulcs, tesztfeladóval.
- Kipróbálva élesben: e-mailes regisztráció és megerősítés, Google-belépés,
  Google Naptár összekapcsolása.
