# Serwer multiplayer

Mały serwer pokoi dla gry Symulator opalania. Działa na darmowym planie Cloudflare Workers.

Uruchomienie: w panelu Cloudflare wybierz **Workers & Pages → Create application → Import a repository**,
wskaż to repozytorium i ustaw:

- nazwa projektu: `symulator-serwer`
- katalog główny (Root directory / Path): `serwer`
- polecenie wdrożenia: `npx wrangler deploy`

Potem w **Settings → Build → Build watch paths** wpisz `serwer/*`, żeby zmiany w samej grze nie uruchamiały serwera od nowa.
