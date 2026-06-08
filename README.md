# booking-manager (MVP: Booking.com)

Pierwsza wersja projektu: lokalne API + extension, które wykonuje akcje na kalendarzu Booking.com przez połączenie WebSocket.

## Co działa teraz

- `GET /api/health` - stan serwera
- `GET /api/clients` - podłączone instancje extension
- `GET /api/atlas` - zapisane mapowania atlasu
- `POST /api/atlas/upsert` - zapis/aktualizacja mapowania `atlas_id -> booking`
- `POST /api/actions/execute` - surowe wysyłanie akcji do extension
- `POST /api/booking/availability` - ustawienie dostępności/niedostępności zakresu dat

## Architektura

- `server/` - Express + `ws` (API i wysyłanie akcji do extension)
- `src/background/` - service worker extension
- `src/contentScript/` - logika Booking na stronie kalendarza

Przepływ:

1. API odbiera request.
2. Serwer wysyła `execute_action` przez WebSocket do extension.
3. Background wybiera kartę Booking i przekazuje akcję do content scriptu.
4. Content script klika komórki `cell-YYYY-MM-DD` w danym pokoju.

## Instalacja

```bash
npm install
cp .env.example .env
```

## Uruchomienie

1. Serwer:

```bash
npm run server:dev
```

2. Build extension:

```bash
npm run build
```

3. W Chrome:
- `chrome://extensions`
- `Developer mode` ON
- `Load unpacked`
- wskaż katalog `build/`

## Atlas (mapowanie identyfikatorów)

Przykład zapisu atlasu:

```bash
curl -X POST http://localhost:8787/api/atlas/upsert \
  -H "Content-Type: application/json" \
  -d '{
    "atlas_id": "villa-krakow-room-1",
    "booking": {
      "hotel_id": "15116932",
      "room_id": "1511693201",
      "lang": "pl",
      "ses": "617bc771286244513060b33d596fbf74",
      "source": "nav",
      "view_mode": "LIST"
    }
  }'
```

`ses` pobierzesz z linku pod przyciskiem `Strona główna` w Extranecie Booking (parametr `ses=...`).

## Ustawianie dostępności

### Oznacz jako niedostępne (blokada)

```bash
curl -X POST http://localhost:8787/api/booking/availability \
  -H "Content-Type: application/json" \
  -d '{
    "atlas_id": "villa-krakow-room-1",
    "check_in": "2026-09-02",
    "check_out": "2026-09-06",
    "available": false
  }'
```

### Oznacz jako dostępne (odblokowanie)

```bash
curl -X POST http://localhost:8787/api/booking/availability \
  -H "Content-Type: application/json" \
  -d '{
    "atlas_id": "villa-krakow-room-1",
    "check_in": "2026-09-02",
    "check_out": "2026-09-06",
    "available": true
  }'
```

`check_out` jest traktowany jako koniec ekskluzywny (jak standard rezerwacji) - akcja obejmie dni od `check_in` do dnia przed `check_out`.

## Dry run

Możesz sprawdzić co *by się zmieniło* bez klikania:

```bash
curl -X POST http://localhost:8787/api/booking/availability \
  -H "Content-Type: application/json" \
  -d '{
    "atlas_id": "villa-krakow-room-1",
    "check_in": "2026-09-02",
    "check_out": "2026-09-06",
    "available": false,
    "dry_run": true
  }'
```

## Ważne założenia MVP

- Kalendarz Booking musi być dostępny dla zalogowanego użytkownika w karcie Chrome.
- `ses` może wygasnąć - wtedy zaktualizuj atlas nową wartością.
- Content script używa selektorów opartych o:
  - `room-<room_id>`
  - `cell-YYYY-MM-DD`
  - klasę `av-cal-list-cell--unavailable`

## Kolejny krok

Następny etap to dorobienie akcji typu `list_properties` i automatycznego odczytu `hotel_id/room_id/ses` bez ręcznego wpisywania atlasu.
