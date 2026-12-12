---
name: entrega
description: Ciclo completo de una entrega en map-editor — comprobaciones (build, typecheck, test, e2e), documentación, commit y subida a la rama correcta, PR con gh api, vigilancia de la CI con aviso al móvil y, tras el merge, vigilancia del despliegue de pages.yml y reinicio de la rama. Úsala cuando el dueño pida entregar, subir o abrir la PR de un cambio terminado, o escriba /entrega.
---

# /entrega — el ciclo completo de una PR

Una entrega = **una PR**. Si hay dos cambios pedidos, dos PR (la segunda cuando la primera esté fusionada si comparten rama). Todo se hace desde la raíz del repo. Habla al dueño en español; no le pidas aprobaciones que solo se pueden dar desde el ordenador (está con el móvil).

## 1. Comprobaciones

```bash
pnpm build && pnpm typecheck && pnpm test
```

- Si cambió la API pública de core, `pnpm build` ya reconstruye `packages/core/dist` antes que el resto.
- Lanza la batería e2e **en segundo plano** (tarda ~6–7 min) y sigue con los pasos 2–3 mientras corre:
  `cd apps/demo && pnpm build && npx playwright test --trace off` (con `run_in_background`).
- Si se tocó la UI, comprueba que hay o se ha añadido cobertura en `apps/demo/e2e/mobile.spec.ts` (pantalla estrecha y táctil).
- No subas nada con tests en rojo. Nunca saltes, desactives ni pongas en cuarentena un test para que pase.

## 2. Documentación

- `README.md` (en **inglés**, para usuarios del editor, sin fases ni detalles internos): describe el comportamiento nuevo o cambiado.
- `CLAUDE.md`: arquitectura, ficheros nuevos, decisiones y lo pendiente (p. ej. la línea de la fase 2 de topología).
- No ejecutes prettier con su configuración por defecto.

## 3. Commit y subida

1. Comprueba la rama y su seguimiento **antes** de hacer commit:
   ```bash
   git status -sb && git branch -vv | grep '^\*'
   ```
   Debe ser la rama de desarrollo indicada para la sesión, siguiendo `origin/<la misma rama>`. Si el seguimiento falta o apunta a otra rama: `git branch --set-upstream-to=origin/<rama>` (o súbela con `-u`).
2. Mensaje de commit en español. **Sin** línea `Claude-Session:` ni «Generated with Claude Code»; el `Co-Authored-By` sí vale.
3. Sube siempre de forma explícita y **verifica** que llegó:
   ```bash
   git push -u origin <rama>
   git fetch origin <rama> && [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/<rama>)" ] && echo subido
   ```
   Si el push falla por red, reintenta hasta 4 veces con espera creciente. Si se rechaza porque la rama remota tiene commits que no tienes, `git fetch origin <rama> && git merge --no-edit FETCH_HEAD` y vuelve a subir (nunca force-push). No continúes al paso 4 sin ver «subido».

## 4. Crear la PR

Solo con `gh api` (el `gh pr` no funciona aquí). Prepara `body.json` en el scratchpad:

```json
{ "title": "…", "head": "<rama>", "base": "main", "body": "…" }
```

```bash
gh api repos/cesarargul/map-editor/pulls --input body.json --jq '.number, .html_url'
```

Cuerpo de la PR en español, con estas secciones fijas:

```markdown
## Qué cambia
- …

## Decisiones tomadas
- … (y por qué)

## Qué queda fuera
- … (pendiente, descartado o para otra PR)

## Pruebas
- build, typecheck, test: ✅
- e2e: ✅ (o el resultado real, con los fallos si los hay)
```

Sin «Generated with Claude Code» ni enlace a la sesión en el cuerpo.

## 5. Vigilar la CI y avisar

1. `subscribe_pr_activity` (owner `cesarargul`, repo `map-editor`, número de la PR).
2. Respaldo por si no llegan los eventos: una tarea en segundo plano que espere a que terminen todos los check-runs del último commit:
   ```bash
   sha=$(git rev-parse HEAD); until out=$(gh api "repos/cesarargul/map-editor/commits/$sha/check-runs" --jq '[.check_runs[] | select(.status!="completed")] | length') && [ "$out" = 0 ] && [ "$(gh api "repos/cesarargul/map-editor/commits/$sha/check-runs" --jq '.total_count')" -gt 0 ]; do sleep 30; done; gh api "repos/cesarargul/map-editor/commits/$sha/check-runs" --jq '.check_runs[] | "\(.name): \(.conclusion)"'
   ```
3. Al terminar (pase o falle), **notificación push** con el resultado y la URL de la demo de la PR (`https://cesarargul.github.io/map-editor/pr-<n>/`).
4. Si falla:
   - Un fallo propio: corrige, commit nuevo y vuelve al paso 3 (un push nuevo cancela la ejecución anterior).
   - Un fallo intermitente o de infraestructura (un shard de e2e que no reproduce en local, un error de red del runner): relanza **solo ese job**:
     ```bash
     gh api -X POST repos/cesarargul/map-editor/actions/jobs/<job_id>/rerun
     ```
     (el `job_id` sale de `actions/runs/<run_id>/jobs`). Nunca un commit vacío ni cerrar y reabrir la PR para relanzar la CI.

## 6. Tras el merge

1. Vigila el `pages.yml` del commit de merge en segundo plano:
   ```bash
   sha=<sha del merge>; until r=$(gh api "repos/cesarargul/map-editor/actions/workflows/pages.yml/runs?head_sha=$sha&event=push" --jq '.workflow_runs[0] | select(.status=="completed") | "\(.id) \(.conclusion)"' 2>/dev/null) && [ -n "$r" ]; do sleep 30; done; echo "$r"
   ```
   Al terminar, **notificación push** con el resultado.
2. `unsubscribe_pr_activity` de la PR.
3. Reinicia la rama a `main` y fija su seguimiento:
   ```bash
   git fetch origin main && git checkout -B <rama> origin/main
   git push --force-with-lease -u origin <rama>   # solo contiene historia ya fusionada
   git branch --set-upstream-to=origin/<rama>
   git status -sb   # debe mostrar «## <rama>...origin/<rama>» sin ahead/behind
   ```
   Si quedaban commits sin fusionar, rebasa esos commits sobre la rama nueva en vez de descartarlos.
