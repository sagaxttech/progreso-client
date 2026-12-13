# Especificación técnica: respaldos de Supabase en Cloudflare R2

**Proyecto:** Progreso  
**Estado:** workflow implementado (`.github/workflows/backup-production.yml`), pendiente de la
primera ejecución piloto en `main`  
**Fecha:** 22 de noviembre de 2026 (actualizada con la implementación)  
**Alcance:** base de datos PostgreSQL de producción

## 1. Resumen ejecutivo

Progreso debe generar respaldos lógicos de su base de datos Supabase mediante un
workflow programado de GitHub Actions, cifrarlos antes de salir del runner y almacenarlos
en un bucket privado de Cloudflare R2.

Cloudflare R2 **no crea el backup de PostgreSQL**. R2 será solamente el almacenamiento
externo. La extracción, validación, cifrado y carga serán responsabilidad del workflow.

La solución recomendada es:

1. GitHub Actions ejecuta diariamente `supabase db dump` contra producción.
2. El dump se divide en roles, esquema y datos, siguiendo el procedimiento oficial de
   Supabase.
3. Los archivos se empaquetan y cifran del lado cliente con una clave pública de `age`.
4. Se calcula un checksum SHA-256 del artefacto cifrado.
5. El artefacto se sube a un bucket privado de R2 mediante su API compatible con S3.
6. R2 aplica retención, bloqueo contra borrado y eliminación por ciclo de vida.
7. Periódicamente se realiza una restauración de prueba en un entorno aislado.

### Decisión de costo

La primera versión **puede operar sin pago** mientras se mantenga dentro de los límites
gratuitos vigentes de Cloudflare R2 y de los minutos incluidos de GitHub Actions. No debe
presentarse como costo cero garantizado.

La capa gratuita actual de R2 Standard incluye mensualmente:

- 10 GB-mes de almacenamiento.
- 1 millón de operaciones Class A.
- 10 millones de operaciones Class B.
- egreso gratuito desde R2.

El costo relevante será principalmente el almacenamiento acumulado, no las pocas
operaciones diarias del workflow. Si se excede el límite, R2 cobra por consumo. La tarifa
oficial debe revisarse antes de activar producción porque puede cambiar.

## 2. Situación actual verificada

- Supabase Free no incluye backups automáticos administrados. Supabase recomienda que los
  proyectos Free exporten periódicamente la base con Supabase CLI y conserven una copia
  fuera de la plataforma.
- El repositorio ya utiliza GitHub Actions para CI/CD, Supabase CLI y Cloudflare Wrangler.
- `wrangler.jsonc` configura únicamente el despliegue estático de Angular; no existe un
  servicio de backups.
- La aplicación actualmente no usa Supabase Storage como repositorio de archivos.
- Las migraciones de `supabase/migrations/` siguen siendo la fuente autoritativa del
  esquema, pero no reemplazan un backup de los datos.

## 3. Objetivos

### 3.1 Objetivos funcionales

- Generar un respaldo automático diario de producción.
- Permitir una ejecución manual controlada antes de cambios de alto riesgo.
- Conservar los respaldos fuera de Supabase.
- Evitar que una credencial de R2 exponga el contenido financiero en texto plano.
- Detectar fallos de generación, cifrado o carga.
- Probar que el respaldo puede restaurarse.

### 3.2 Objetivos de recuperación

- **RPO inicial:** hasta 24 horas de datos, por tratarse de un backup nocturno.
- **RTO inicial:** no se promete un valor hasta medir una restauración real.
- **Objetivo de restauración:** recuperar esquema, datos, relaciones, políticas, funciones y
  las identidades necesarias para que los usuarios puedan volver a operar.

Esta solución no proporciona recuperación a un punto exacto en el tiempo (PITR). Si el
negocio exige perder como máximo minutos, será necesario evaluar Supabase Pro/PITR u otra
arquitectura de replicación.

## 4. Arquitectura propuesta

```mermaid
flowchart LR
    A[GitHub Actions\ncron y ejecución manual] --> B[Supabase CLI\ndump lógico]
    B --> C[roles.sql\nschema.sql\ndata.sql]
    C --> D[Empaquetado y cifrado\nage]
    D --> E[SHA-256 y manifiesto]
    E --> F[(Cloudflare R2\nbucket privado)]
    F --> G[Retención y Bucket Lock]
    F --> H[Restauración de prueba\nentorno aislado]
    H --> I[Informe de integridad\ny RTO medido]
```

### 4.1 Responsabilidades

| Componente | Responsabilidad |
|---|---|
| GitHub Actions | Programar, ejecutar y auditar el proceso. |
| Supabase CLI | Producir los dumps lógicos de PostgreSQL. |
| `age` | Cifrar el artefacto antes de almacenarlo. |
| SHA-256 | Verificar integridad durante carga y restauración. |
| Cloudflare R2 | Conservar los objetos cifrados fuera de Supabase. |
| R2 Bucket Lock | Evitar sobrescritura o borrado prematuro. |
| R2 Lifecycle | Eliminar automáticamente objetos fuera de retención. |
| Runbook de restauración | Definir el procedimiento humano y sus validaciones. |

## 5. Por qué usar GitHub Actions y no un Cloudflare Worker

El backup necesita ejecutar herramientas nativas como Supabase CLI/`pg_dump`, manejar
archivos temporales, comprimirlos y realizar verificaciones. Un runner Linux de GitHub
Actions está preparado para ese trabajo.

Un Worker con Cron Trigger sería una capa adicional que no resuelve por sí sola la
extracción de PostgreSQL y agrega complejidad operativa. No aporta valor en esta primera
versión.

Cloudflare participa donde es fuerte: almacenamiento S3, retención y egreso económico.

## 6. Alcance del respaldo

### 6.1 Contenido mínimo

Cada ejecución debe producir:

```text
roles.sql
schema.sql
data.sql
manifest.json
checksums.sha256
```

El flujo oficial separa roles, esquema y datos. Esto facilita diagnosticar fallos y
restaurar en el orden correcto.

El `manifest.json` no debe contener secretos ni datos personales. Debe incluir como mínimo:

- proyecto lógico: `cobranzapro`;
- ambiente: `prod` o `dev`;
- fecha UTC de inicio y fin;
- versión de Supabase CLI;
- tamaño de cada archivo;
- checksum del artefacto final;
- resultado de las validaciones;
- identificador del workflow y commit de origen.

### 6.2 Historial de migraciones

Debe evaluarse el respaldo de `supabase_migrations` siguiendo el procedimiento oficial de
restauración. Su finalidad es reconciliar el proyecto restaurado con el historial local de
`supabase/migrations/`; no reemplaza los archivos versionados en Git.

### 6.3 Supabase Auth

No se debe asumir que un dump exitoso garantiza por sí solo la recuperación completa de
usuarios de Auth. Supabase trata algunos esquemas administrados de manera especial.

La prueba de restauración debe confirmar expresamente:

- preservación de los UUID de `auth.users` utilizados por `profiles`;
- integridad de las relaciones con cobradores, clientes y operaciones;
- inicio de sesión de un usuario de prueba restaurado;
- validez de RLS y de los RPC protegidos.

Si esa prueba demuestra que las identidades no son portables con el dump estándar, el
procedimiento deberá incorporar el mecanismo oficial soportado para Auth antes de declarar
la solución lista para producción. No es aceptable recrear usuarios con UUID diferentes y
romper las referencias financieras.

### 6.4 Archivos de Storage

Un backup de base de datos conserva metadatos, pero **no incluye los bytes de los objetos de
Supabase Storage**. Si en el futuro se almacenan fotos del cliente o del DNI:

- los objetos de R2 o Storage requieren una copia separada;
- la base debe conservar sus claves/rutas;
- el simulacro debe verificar tanto filas como archivos;
- no debe declararse recuperación completa si solo se restauró PostgreSQL.

## 7. Diseño del workflow

### 7.1 Disparadores

El workflow es `.github/workflows/backup-production.yml` y tiene:

- `schedule`: todos los días a las `07:00 UTC`, equivalente a `02:00` en Perú;
- `workflow_dispatch`: ejecución manual con la entrada `kind` (`scheduled` o `predeploy`);
- ningún disparador para `pull_request` ni para cada `push`.

Los schedules de GitHub pueden demorarse; el control debe validar la antigüedad del último
backup, no confiar en el minuto exacto de inicio.

### 7.2 Flujo de ejecución

1. Avisar el inicio a healthchecks.io (`$HEALTHCHECK_URL/start`).
2. Enmascarar la contraseña de `SUPABASE_DB_URL` en los logs.
3. Instalar Supabase CLI fijada en `package.json` (`pnpm ci`) y `age` v1.4.0 verificando su
   SHA-256.
4. Ejecutar el dump en un directorio temporal del runner con permisos `700`:

   ```bash
   supabase db dump --db-url "$SUPABASE_DB_URL" -f roles.sql --role-only
   supabase db dump --db-url "$SUPABASE_DB_URL" -f schema.sql
   supabase db dump --db-url "$SUPABASE_DB_URL" -f data.sql --data-only --use-copy \
     -x storage.buckets_vectors -x storage.vector_indexes
   supabase db dump --db-url "$SUPABASE_DB_URL" -f platform-schema.sql -s auth,storage
   ```

5. Rechazar `schema.sql`, `data.sql` o `platform-schema.sql` vacíos y un dump sin filas en
   `auth.users`, `public.profiles`, `public.customers` o `public.loans`.
6. **Prueba de restauración** en una base local desechable del runner (`supabase db start`).
   Las imágenes de Auth y Storage que trae la CLI fijada son más antiguas que las de la
   plataforma, así que la base local reemplaza sus esquemas `auth` y `storage` por los de
   PROD (`platform-schema.sql`) y después sigue el procedimiento oficial:

   ```bash
   psql --single-transaction -v ON_ERROR_STOP=1 \
     --file roles.sql --file schema.sql \
     --command 'SET session_replication_role = replica' --file data.sql
   ```

   Luego verifica:

   - el mismo inventario de objetos que PROD en `public` y `private`
     (`.github/backup/catalog-summary.sql`);
   - la misma cantidad de filas por tabla que el dump;
   - claves foráneas sin huérfanos, cada perfil con su usuario de Auth, al menos un
     administrador activo y las vistas financieras ejecutables
     (`.github/backup/verify-restore.sql`).

   Los errores de psql se muestran solo con su código SQLSTATE y el workflow nunca imprime
   cantidades de filas, porque los logs de Actions del repositorio son públicos.
7. Generar `manifest.json` y `checksums.sha256` de los archivos SQL.
8. Empaquetar, comprimir y cifrar en un solo pipeline:

   ```bash
   tar -cf - roles.sql schema.sql data.sql platform-schema.sql manifest.json checksums.sha256 \
     | zstd -T0 -10 | age -r "$BACKUP_AGE_RECIPIENT" -o "$BACKUP_FILE"
   ```

9. Confirmar que el artefacto empieza con la cabecera de `age` y borrar los SQL sin cifrar.
10. Calcular SHA-256 sobre el archivo cifrado.
11. Cargar el artefacto a R2 con la API S3, guardando su SHA-256 en los metadatos del objeto.
12. Descargar cada objeto cargado y comparar su SHA-256 con el original.
13. Publicar claves, tamaño y SHA-256 en el resumen del run y avisar el éxito a
    healthchecks.io; ante fallo o cancelación, avisar `$HEALTHCHECK_URL/fail`.
14. Detener la base desechable y borrar el directorio temporal siempre.

Si una migración se aplica a PROD mientras corre el backup, la comparación de inventario
puede fallar; basta con volver a ejecutar el workflow.

### 7.3 Conectividad de Supabase

Los runners hospedados por GitHub usan IPv4. Para evitar depender del add-on IPv4 de
Supabase, `SUPABASE_DB_URL` debe usar la cadena **Session Pooler** del proyecto, obtenida del
panel de Supabase.

No deben utilizarse en este workflow:

- la publishable key del frontend;
- `service_role`;
- una URL impresa en logs;
- una contraseña colocada en el repositorio.

La credencial requerida es la cadena de conexión PostgreSQL guardada como secreto del
Environment de producción.

### 7.4 Clave del objeto en R2

Cada backup utilizará una clave inmutable y única:

```text
prod/<clase>/2026/11/22/progreso-prod-20261122T070000Z-r<run_id>-<intento>.tar.zst.age
```

`<clase>` es `daily` en cada ejecución programada; el mismo artefacto se sube además a
`weekly` los domingos (UTC) y a `monthly` el día 1. Una ejecución manual con
`kind=predeploy` solo sube a `predeploy`. El identificador del run evita colisiones entre
reintentos, que Bucket Lock no permitiría sobrescribir.

No se debe sobrescribir un objeto `latest`. Si se necesita localizar el más reciente, se
resuelve por nombre/fecha o mediante un manifiesto no destructivo.

## 8. Configuración de Cloudflare R2

### 8.1 Bucket

- Bucket dedicado y privado: `progreso-prod-backups`.
- Acceso público y dominio personalizado deshabilitados.
- Producción y desarrollo separados por bucket; como mínimo, por credenciales y prefijos
  independientes.
- Región automática de R2, salvo una necesidad regulatoria documentada.

### 8.2 Credenciales

Crear un token R2 S3 limitado exclusivamente al bucket de backups con permisos de lectura y
escritura de objetos. No reutilizar el token amplio de despliegue de Cloudflare.

Configuración del GitHub Environment `Backups`, limitado a la rama `main`:

| Tipo | Nombre | Uso |
|---|---|---|
| Secret | `SUPABASE_DB_URL` | Session Pooler de producción. |
| Secret | `R2_ENDPOINT` | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`. |
| Secret | `R2_ACCESS_KEY_ID` | Identidad S3 limitada al bucket. |
| Secret | `R2_SECRET_ACCESS_KEY` | Secreto S3 limitado al bucket. |
| Secret | `HEALTHCHECK_URL` | URL de ping de healthchecks.io. |
| Variable | `R2_BUCKET` | `progreso-prod-backups`. |
| Variable | `BACKUP_AGE_RECIPIENT` | Clave pública `age` post-cuántica (`age1pq1...`, ~1960 caracteres). |

La clave privada de `age` debe permanecer fuera de R2 y, de ser posible, fuera de GitHub:
gestor de contraseñas empresarial más una copia de contingencia offline. Sin esa clave, el
backup cifrado no puede recuperarse.

### 8.3 Cifrado

R2 cifra objetos en reposo y usa TLS en tránsito. Aun así, Progreso debe cifrar del lado
cliente porque el respaldo contiene datos personales y financieros.

Esto separa dos riesgos:

- una filtración del bucket solo expone archivos cifrados;
- la clave privada de recuperación no queda almacenada junto al backup.

### 8.4 Inmutabilidad y ciclo de vida

Configurar Bucket Lock y Lifecycle de forma coordinada. El bloqueo tiene precedencia sobre
la eliminación automática.

Configuración aplicada en `progreso-prod-backups`:

| Prefijo | Frecuencia | Bloqueo (Bucket Lock) | Eliminación (Lifecycle) |
|---|---|---:|---:|
| `prod/daily/` | 1 por día | 7 días | 8 días |
| `prod/weekly/` | Domingos | 35 días | 36 días |
| `prod/monthly/` | Día 1 | 365 días | 366 días |
| `prod/predeploy/` | Manual | 29 días | 30 días |

Los valores definitivos deben aprobarse según el tamaño real y las obligaciones del
negocio. No se recomienda un bloqueo indefinido para datos personales porque impide atender
una política de eliminación.

## 9. Estimación de costo

### 9.1 Fórmula

El cálculo debe realizarse sobre el artefacto **comprimido y cifrado**, no sobre el tamaño
nominal de PostgreSQL:

```text
GB-mes retenidos ≈ tamaño_promedio_backup_GB × cantidad_promedio_de_copias
```

Con 30 copias diarias, para permanecer por debajo de 10 GB el backup promedio debe ser
menor a aproximadamente 0.33 GB, sin contar copias mensuales.

Ejemplo ilustrativo:

```text
200 MB × 30 diarios  = 6.0 GB
200 MB × 6 mensuales = 1.2 GB
Total aproximado     = 7.2 GB-mes
```

Ese ejemplo entraría en la capa gratuita actual, pero no demuestra el tamaño real de
Progreso. Durante el piloto se deben registrar:

- tamaño de `roles.sql`, `schema.sql` y `data.sql`;
- tamaño comprimido y cifrado;
- crecimiento mensual;
- número real de copias retenidas;
- operaciones R2 consumidas.

### 9.2 Otros costos posibles

- GitHub Actions: un repositorio privado tiene minutos incluidos según el plan; el exceso
  puede facturarse.
- Supabase: la exportación no agrega backups administrados ni PITR al plan Free.
- Restauraciones de prueba: consumen minutos de CI y recursos temporales.
- R2: al exceder el free tier, el almacenamiento y operaciones se cobran por uso.

Conclusión: para el volumen actual esperado, la probabilidad de permanecer en costo cero es
alta, pero debe confirmarse después del primer mes de medición.

## 10. Procedimiento de restauración

La restauración nunca debe comenzar directamente sobre producción.

1. Registrar el incidente y autorizar la recuperación.
2. Elegir un backup por fecha y ambiente.
3. Descargar el objeto cifrado desde R2.
4. Verificar SHA-256 antes de descifrar.
5. Descifrar con la clave privada custodiada.
6. Restaurar primero en un proyecto Supabase aislado o PostgreSQL temporal compatible.
7. Restaurar roles, esquema y datos en el orden indicado por Supabase.
8. Reconciliar el historial de migraciones.
9. Ejecutar las validaciones funcionales y financieras.
10. Medir y registrar el tiempo total de recuperación.
11. Autorizar el cutover únicamente después de la aceptación técnica y del responsable del
    negocio.

### 10.1 Validaciones mínimas posteriores

- conteo de filas de tablas financieras principales;
- integridad de claves foráneas y constraints;
- existencia de vistas, triggers, funciones y RPC;
- políticas RLS habilitadas y efectivas;
- login de admin, supervisor y cobrador de prueba;
- aislamiento de cartera entre cobradores;
- consistencia entre préstamos, cuotas, pagos y saldos;
- cierre de caja y días validados protegidos;
- ausencia de archivos SQL en texto plano después del proceso.

El resultado del simulacro debe quedar documentado. Un archivo subido correctamente **no es
prueba de que el sistema pueda recuperarse**.

## 11. Monitoreo y alertas

### 11.1 Controles automáticos

- El workflow falla ante cualquier comando fallido.
- El dump no puede ser cero bytes.
- El artefacto cifrado debe existir y tener checksum.
- El backup debe restaurarse y verificarse antes de cifrarse.
- El objeto descargado de R2 debe tener el mismo SHA-256 que el artefacto.
- Los logs no deben revelar URLs con contraseña, contenido del dump ni cantidades de filas.

### 11.2 Alertas

Un check de healthchecks.io (`progreso-prod-backup`, periodo 1 día, gracia 2 horas) actúa
como dead man's switch: avisa por correo si el workflow reporta fallo o si no reporta éxito
a tiempo (por ejemplo, porque GitHub no ejecutó el schedule).

### 11.3 Simulacros

- Restauración técnica trimestral como mínimo.
- Restauración adicional después de cambios relevantes en Auth, RLS o estructura
  financiera.
- Registro del backup usado, duración, fallos encontrados y acciones correctivas.

## 12. Separación entre DEV y PROD

- Los backups de DEV y PROD no comparten credenciales.
- Un workflow de DEV nunca puede escribir en el bucket de producción.
- Una restauración de DEV nunca se promueve automáticamente a PROD.
- Los datos reales no deben descargarse a equipos personales sin autorización y controles.
- El backup obligatorio es PROD; DEV puede tener una retención menor o prescindir de copias
  históricas si es reconstruible.

## 13. Seguridad del workflow

- Acciones de terceros fijadas por SHA completo.
- `permissions: contents: read` como valor base.
- Environment `Backups`, limitado a `main`, con secretos separados del despliegue.
- `timeout-minutes` y `concurrency` para evitar ejecuciones solapadas.
- Dependencias con versiones exactas; nunca `latest`.
- Archivos temporales fuera del workspace y borrados al terminar.
- Sin publicación como GitHub Artifact ni commit dentro del repositorio.
- Sin impresión de secretos mediante `set -x` o mensajes de depuración.
- Token R2 rotado periódicamente y revocado ante una sospecha de exposición.

## 14. Plan de implementación

### Etapa 1 — piloto manual

- Crear bucket privado y credencial limitada.
- Medir el tamaño de un dump de DEV.
- Generar, cifrar, cargar y descargar un backup manual.
- Restaurarlo en un entorno aislado.
- Confirmar recuperación de Auth, RLS y datos financieros.

**Salida:** evidencia de que el formato es recuperable y primera medición de tamaño/RTO.

### Etapa 2 — automatización de producción

- [x] Crear `.github/workflows/backup-production.yml`.
- [x] Configurar el Environment `Backups`.
- [ ] Activar ejecución diaria y manual (al llegar el workflow a `main`).
- [x] Configurar Lifecycle y Bucket Lock.
- Documentar `docs/runbooks/restore-production-backup.md`.

**Salida:** backup nocturno cifrado, verificado y retenido.

### Etapa 3 — control operativo

- [x] Alerta por fallo o ausencia de backup (healthchecks.io).
- Programar simulacro trimestral.
- Revisar consumo de R2 y GitHub Actions mensualmente.
- Ajustar retención usando el crecimiento real.

**Salida:** proceso medible, auditable y probado.

## 15. Criterios de aceptación

La estrategia se considera lista para producción cuando:

- [ ] El workflow puede ejecutarse manualmente y por horario.
- [ ] Ningún dump sin cifrar sale del runner.
- [ ] R2 no permite acceso público.
- [ ] La credencial solo tiene acceso al bucket previsto.
- [ ] Cada objeto tiene nombre único, manifiesto y checksum verificable.
- [ ] Un fallo parcial termina el workflow con estado fallido.
- [ ] Lifecycle y Bucket Lock respetan la retención aprobada.
- [ ] Se restauró un backup en un entorno aislado.
- [ ] La restauración conserva usuarios/UUID, RLS, RPC y relaciones financieras.
- [ ] Se midieron tamaño, RPO real y RTO real.
- [ ] Existe un runbook que otra persona del equipo puede seguir.

## 16. Riesgos y mitigaciones

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Backup cifrado pero clave privada perdida | Irrecuperable | Custodia doble y prueba de descifrado. |
| Token R2 comprometido | Borrado o lectura de objetos | Menor privilegio, cifrado cliente y Bucket Lock. |
| Dump incompleto de Auth | Usuarios inaccesibles | Prueba obligatoria de login y UUID restaurados. |
| Workflow verde con datos inválidos | Falsa seguridad | Restore drill y validaciones de negocio. |
| Crecimiento superior a 10 GB-mes | Costo R2 | Medición mensual y ajuste de retención. |
| Backup diario insuficiente | Pérdida de hasta 24 h | Evaluar mayor frecuencia o plan con PITR. |
| Objeto bloqueado demasiado tiempo | Imposibilidad de eliminar PII | Retención definida, no bloqueo indefinido. |
| URL de DB filtrada en logs | Compromiso de producción | Secret masking y comandos sin trazas sensibles. |

## 17. Fuera de alcance inicial

- PITR o replicación continua.
- Restauración automática sobre producción.
- Backup de artefactos de Angular, porque el código y build se regeneran desde Git.
- Backup de objetos de Storage mientras la aplicación no los use.
- Uso de un Cloudflare Worker como ejecutor de `pg_dump`.
- Panel administrativo para operar backups desde la aplicación.

## 18. Recomendación final

Implementar GitHub Actions + Supabase CLI + cifrado `age` + Cloudflare R2 es una solución
adecuada y proporcional para Progreso en Supabase Free.

No conviene construir un sistema complejo ni un Worker adicional. La prioridad no es solo
“guardar un archivo”, sino demostrar periódicamente que los usuarios, RLS y operaciones
financieras pueden restaurarse de forma consistente.

Antes de automatizar PROD, el equipo debe completar un piloto de restauración con DEV o un
entorno aislado. Esa prueba determinará el tamaño real, el RTO y si la capa gratuita es
suficiente.

## 19. Referencias oficiales

- [Supabase: Database Backups](https://supabase.com/docs/guides/platform/backups)
- [Supabase: backups en el plan Free](https://supabase.com/kb/faqs/platform/free-plan-backups)
- [Supabase: backups automatizados con GitHub Actions](https://supabase.com/docs/guides/deployment/ci/backups)
- [Supabase: backup y restore entre proyectos](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
- [Supabase CLI: referencia de `db dump`](https://supabase.com/docs/reference/cli/introduction)
- [Cloudflare R2: precios](https://developers.cloudflare.com/r2/pricing/)
- [Cloudflare R2: API compatible con S3](https://developers.cloudflare.com/r2/get-started/s3/)
- [Cloudflare R2: Object Lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
- [Cloudflare R2: Bucket Locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
- [Cloudflare R2: seguridad y cifrado](https://developers.cloudflare.com/r2/reference/data-security/)
- [GitHub Actions: facturación y uso](https://docs.github.com/en/actions/concepts/billing-and-usage)
