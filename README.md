# telegram-webos

PoC de cliente Telegram para LG webOS TV usando TDLib en el dispositivo (sin servidor externo).

## Estado

- Login QR real con TDLib (`tdjson`) desde un bridge nativo ARM.
- UI webOS mínima: muestra QR, estado de sesión y botón de logout.
- Servicio JS de webOS lanza el bridge, lee credenciales locales y expone métodos Luna (`start`, `getState`, `logout`).

## Estructura

- `app/` — app webOS (frontend).
- `service/` — servicio JS webOS.
- `bridge/` — bridge C++ (`tdjson`) + CMake/toolchain para cross-build ARM soft-float.
- `scripts/` — utilidades de prueba por CDP/Luna.

## Credenciales (NO commitear)

Crear en la TV un archivo local legible por el servicio:

```bash
mkdir -p /tmp/tdlibpoc
cat > /tmp/tdlibpoc/credentials.json <<'JSON'
{"apiId":123456,"apiHash":"TU_API_HASH"}
JSON
chmod 640 /tmp/tdlibpoc/credentials.json
```

La ruta por defecto es `/tmp/tdlibpoc/credentials.json` (configurable en `service/tdlibpoc_service.js`).

## Build / empaquetado

1. Compilar TDLib para `arm-linux-musleabi` (webOS TV 4.x / armv7 soft-float) y generar el binario `tdbridge`.
2. Copiar `tdbridge` a `service/bin/tdbridge`.
3. Empaquetar:

```bash
ares-package -o ./bin ./app ./service
```

## Seguridad

- No incluir `apiId/apiHash`, tokens, sesiones TDLib ni `credentials.json` en git.
- Mantener credenciales en archivo local con permisos mínimos.
- Validar inputs y no exponer errores internos al usuario.
