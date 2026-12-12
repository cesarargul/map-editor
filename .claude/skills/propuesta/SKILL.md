---
name: propuesta
description: Explicar una función grande antes de implementarla — qué se va a hacer, casos, tratamiento de la Z, qué queda fuera y preguntas cerradas — sin tocar código hasta la respuesta del dueño. Úsala cuando se pida una funcionalidad nueva de cierto tamaño (topología, herramientas de geometría, nuevos formatos o servicios…) o el dueño escriba /propuesta.
---

# /propuesta — explicar antes de implementar

Para funciones grandes (como los nodos en cruces de la fase 2 de topología): primero una propuesta, luego el código. **No edites ningún fichero del repo hasta que el dueño responda.** Leer código, buscar y probar en el scratchpad sí está permitido, y conviene: la propuesta debe basarse en cómo está hecho el código de verdad (`CLAUDE.md`, `docs/ANALISIS.md`, los módulos afectados).

Escribe en español, en el chat (el dueño lo lee en el móvil: frases cortas, listas, sin tablas anchas ni bloques de código largos).

## Estructura

### Qué voy a hacer
Dos o tres frases con el comportamiento que verá el usuario, y dónde aparece en la interfaz (botón, casilla, menú, diálogo), pensando en pantalla estrecha y táctil.

### Casos
Lista de situaciones concretas y qué pasa en cada una: el caso normal, los bordes (geometrías vacías o degeneradas, multipartes, capas sin permiso de edición, tolerancias, deshacer/rehacer, selección múltiple) y la interacción con lo que ya existe (topología, ajuste, modo ortogonal, autoguardado…).

### Cómo trato la Z
Qué Z reciben los vértices nuevos o modificados (interpolada, la del vértice existente, la de la otra geometría, ninguna) y qué ocurre con capas sin Z o con Z mezcladas. Siempre explícito, aunque sea «no aplica».

### Dónde va en el código
Módulos y ficheros que se tocarían o crearían, y pruebas previstas (unitarias en core, e2e incluyendo móvil).

### Qué queda fuera
Lo que no entra en esta entrega y por qué (pendiente para otra PR, descartado, depende de otra cosa).

### Preguntas
Al final, preguntas **cerradas** numeradas, cada una con las opciones y la recomendada marcada, para que se puedan responder con «1a, 2b»:

1. ¿…? a) … (recomendada) · b) …

Si no hay nada que decidir, dilo y pregunta solo si se puede empezar.

## Después

Cuando el dueño responda, implementa según lo acordado y entrega con `/entrega`. Las decisiones tomadas y lo que queda fuera pasan a esas secciones del cuerpo de la PR.
