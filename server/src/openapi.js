import { SERVICE_NAME, SERVICE_VERSION } from './config.js'

// Hand-written OpenAPI 3.0 spec. Paths are relative to the `/api` server base,
// so Swagger UI calls e.g. /api/health. Endpoints are grouped by section/platform
// via tags so the docs read as "per platform" just like the UI.
export function buildOpenApiSpec() {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Booking Manager API',
      version: SERVICE_VERSION,
      description:
        'Lokalne API sterujące rozszerzeniem przeglądarki, które wykonuje akcje na panelach platform ' +
        'rezerwacyjnych (na razie Booking.com). Endpsy są pogrupowane per platforma. ' +
        `Usługa: ${SERVICE_NAME}.`,
    },
    servers: [{ url: '/api', description: 'Lokalny serwer' }],
    tags: [
      { name: 'System', description: 'Stan serwera i podłączone rozszerzenia' },
      { name: 'Platformy', description: 'Lista platform i ich możliwości' },
      { name: 'Booking — Siatka', description: 'Odczyt kalendarza (pokoje × dni) przez rozszerzenie' },
      { name: 'Booking — Dostępność', description: 'Otwieranie/zamykanie dni (otwarty/zajęty)' },
      { name: 'Booking — Ceny', description: 'Ustawianie cen per plan taryfowy' },
      { name: 'Atlas', description: 'Mapowanie atlas_id → dane Booking (hotel_id, ses, room_id)' },
      { name: 'Zaawansowane', description: 'Surowe wysyłanie akcji do rozszerzenia' },
    ],
    components: {
      securitySchemes: {
        ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'x-api-key' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: { success: { type: 'boolean', example: false }, error: { type: 'string' } },
        },
        Platform: {
          type: 'object',
          properties: {
            name: { type: 'string', example: 'booking' },
            label: { type: 'string', example: 'Booking.com' },
            capabilities: {
              type: 'array',
              items: { type: 'string', enum: ['list_availability', 'set_availability', 'set_price'] },
            },
            currency: { type: 'string', example: 'PLN' },
          },
        },
        AvailabilityRequest: {
          type: 'object',
          required: ['atlas_id', 'check_in', 'check_out', 'available'],
          properties: {
            atlas_id: { type: 'string', example: 'villa-krakow-room-1' },
            check_in: { type: 'string', format: 'date', example: '2026-09-02' },
            check_out: {
              type: 'string',
              format: 'date',
              example: '2026-09-06',
              description: 'Koniec ekskluzywny (jak standard rezerwacji).',
            },
            available: {
              type: 'boolean',
              description: 'true = otwarty (dostępny), false = zajęty (niedostępny)',
            },
            room_id: { type: 'string', description: 'Nadpisuje room_id z atlasu' },
            dry_run: { type: 'boolean', default: false, description: 'Tylko podgląd, bez zmian' },
            instance_id: { type: 'string', description: 'Konkretne rozszerzenie (opcjonalne)' },
          },
        },
        PriceRequest: {
          type: 'object',
          required: ['atlas_id', 'rate_plan_id', 'check_in', 'check_out', 'price'],
          properties: {
            atlas_id: { type: 'string', example: 'villa-krakow-room-1' },
            room_id: { type: 'string', description: 'Nadpisuje room_id z atlasu' },
            rate_plan_id: {
              type: 'string',
              description: 'Identyfikator lub nazwa planu taryfowego (np. "Standard Rate")',
              example: 'Standard Rate',
            },
            check_in: { type: 'string', format: 'date', example: '2026-09-02' },
            check_out: { type: 'string', format: 'date', example: '2026-09-06' },
            price: { type: 'number', example: 350, description: 'Cena za noc' },
            currency: { type: 'string', example: 'PLN' },
            dry_run: { type: 'boolean', default: false },
            instance_id: { type: 'string' },
          },
        },
        AtlasUpsertRequest: {
          type: 'object',
          required: ['atlas_id', 'booking'],
          properties: {
            atlas_id: { type: 'string', example: 'villa-krakow-room-1' },
            booking: {
              type: 'object',
              required: ['hotel_id'],
              properties: {
                hotel_id: { type: 'string', example: '15116932' },
                room_id: { type: 'string', example: '1511693201' },
                ses: { type: 'string', description: 'Token sesji z linku w Extranecie' },
                lang: { type: 'string', default: 'pl' },
                source: { type: 'string', default: 'nav' },
                view_mode: { type: 'string', default: 'LIST' },
              },
            },
          },
        },
        ActionResult: {
          type: 'object',
          properties: { success: { type: 'boolean' }, data: { type: 'object' }, meta: { type: 'object' } },
        },
      },
    },
    security: [{ ApiKeyHeader: [] }, {}],
    paths: {
      '/health': {
        get: {
          tags: ['System'],
          summary: 'Stan serwera',
          security: [{}],
          responses: { 200: { description: 'OK' } },
        },
      },
      '/clients': {
        get: {
          tags: ['System'],
          summary: 'Podłączone rozszerzenia (instancje)',
          responses: { 200: { description: 'Lista klientów' } },
        },
      },
      '/platforms': {
        get: {
          tags: ['Platformy'],
          summary: 'Lista obsługiwanych platform i ich możliwości',
          responses: {
            200: {
              description: 'Platformy',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      success: { type: 'boolean' },
                      data: { type: 'array', items: { $ref: '#/components/schemas/Platform' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/platforms/{platform}/calendar': {
        post: {
          tags: ['Booking — Siatka'],
          summary: 'Odczytaj kalendarz (pokoje × dni + plany taryfowe) przez rozszerzenie',
          description: 'Wymaga podłączonego rozszerzenia z włączonym „Sterowanie z serwera/API".',
          parameters: [
            { name: 'platform', in: 'path', required: true, schema: { type: 'string', example: 'booking' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['atlas_id', 'check_in', 'check_out'],
                  properties: {
                    atlas_id: { type: 'string', example: 'villa-krakow-room-1' },
                    check_in: { type: 'string', format: 'date', example: '2026-09-01' },
                    check_out: { type: 'string', format: 'date', example: '2026-09-30' },
                  },
                },
              },
            },
          },
          responses: { 200: { description: 'Dane siatki (rooms, dates, ratePlans)' } },
        },
      },
      '/platforms/{platform}/availability': {
        post: {
          tags: ['Booking — Dostępność'],
          summary: 'Ustaw dostępność (otwarty/zajęty) dla zakresu dat',
          parameters: [
            { name: 'platform', in: 'path', required: true, schema: { type: 'string', example: 'booking' } },
          ],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AvailabilityRequest' } } },
          },
          responses: {
            200: { description: 'Wynik akcji', content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionResult' } } } },
            404: { description: 'Nieznana platforma lub brak atlasu', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          },
        },
      },
      '/platforms/{platform}/price': {
        post: {
          tags: ['Booking — Ceny'],
          summary: 'Ustaw cenę per plan taryfowy dla zakresu dat',
          parameters: [
            { name: 'platform', in: 'path', required: true, schema: { type: 'string', example: 'booking' } },
          ],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/PriceRequest' } } },
          },
          responses: {
            200: { description: 'Wynik akcji', content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionResult' } } } },
            404: { description: 'Nieznana platforma lub brak atlasu', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          },
        },
      },
      '/atlas': {
        get: { tags: ['Atlas'], summary: 'Pobierz zapisane mapowania atlasu', responses: { 200: { description: 'Atlas' } } },
      },
      '/atlas/upsert': {
        post: {
          tags: ['Atlas'],
          summary: 'Zapisz/aktualizuj mapowanie atlas_id → Booking',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AtlasUpsertRequest' } } },
          },
          responses: { 200: { description: 'Zapisano' }, 400: { description: 'Błąd walidacji' } },
        },
      },
      '/actions/execute': {
        post: {
          tags: ['Zaawansowane'],
          summary: 'Wyślij surową akcję do rozszerzenia',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['action'],
                  properties: {
                    action: { type: 'object', properties: { type: { type: 'string' } } },
                    instance_id: { type: 'string' },
                    timeout_ms: { type: 'integer' },
                  },
                },
              },
            },
          },
          responses: { 200: { description: 'Wynik' } },
        },
      },
    },
  }
}
