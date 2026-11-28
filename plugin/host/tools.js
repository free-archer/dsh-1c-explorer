/**
 * The `bsl_*` tools: read, outline, find and the guarded fragment writer.
 *
 * Design rules (see SPEC §5):
 *   - every tool works on ONE file or the search index, never on "some file
 *     somewhere": the agent always names the path it got from the explorer;
 *   - `bsl_read` numbers lines, so the model can quote `old_string` exactly;
 *   - `bsl_edit` refuses anything that would leave the target fragment or break
 *     the module skeleton — that refusal is the guarantee, not the prompt text;
 *   - `bsl_edit` is only registered in `strict` mode; in `soft` mode the agent
 *     edits with the built-in `edit` tool and the boundaries live in the prompt.
 *
 * @module dsh-1c-explorer/host/tools
 */

import { EditGuardError, applyGuardedEdit } from './edit.js'
import { findMethods, numberedSlice, readDocument, resolveFile, rootsFor, searchCodebase, writeDocument } from './codebase.js'
import { fingerprint } from '../shared/bsl-context.js'
import { PathPolicyError } from './paths.js'

/** Default/maximum number of lines one read returns. */
const READ_LINES_DEFAULT = 200
const READ_LINES_MAX = 400

/** Convert a policy/guard failure into an Error the model can act on. */
function asToolError(error) {
  if (error instanceof EditGuardError) return new Error(`${error.code}: ${error.message}`)
  if (error instanceof PathPolicyError) return new Error(`${error.code}: ${error.message}`)
  return error instanceof Error ? error : new Error(String(error))
}

/**
 * Build the tool definitions.
 * @param {object} deps - plugin dependencies.
 * @param {() => { roots: string[], enforcement: 'strict' | 'soft' }} deps.getConfig - live config reader.
 * @returns {object[]} tool definitions to register.
 */
export function createTools({ getConfig }) {
  /** Roots for one call: config roots plus the calling session's workspace. */
  const rootsOf = (exec) => rootsFor(exec?.agent?.session?.header?.cwd, getConfig())

  const tools = [
    {
      name: 'bsl_outline',
      description:
        'Оглавление модуля 1С (*.bsl): методы (имя, вид, директивы, Экспорт, диапазон строк) и области #Область. '
        + 'Используй перед правкой, чтобы понять структуру файла; диапазоны строк нужны для bsl_read и bsl_edit.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: 'Путь модуля относительно корня кодовой базы или абсолютный.' },
        },
        required: ['path'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string' },
            root: { type: 'string' },
            lines: { type: 'integer' },
            methods: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string' },
                  kind: { type: 'string' },
                  directives: { type: 'array', items: { type: 'string' } },
                  exported: { type: 'boolean' },
                  startLine: { type: 'integer' },
                  endLine: { type: 'integer' },
                },
                required: ['name', 'kind', 'startLine', 'endLine'],
              },
            },
            regions: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string' },
                  startLine: { type: 'integer' },
                  endLine: { type: 'integer' },
                },
                required: ['name', 'startLine', 'endLine'],
              },
            },
          },
          required: ['path', 'methods'],
        },
        render: (_args, value) => [{
          type: 'text',
          text: [
            `${value.path} — ${value.lines ?? '?'} стр., методов: ${value.methods.length}`,
            ...value.methods.map(
              (method) => `  ${method.startLine}–${method.endLine}  ${method.kind} ${method.name}${method.exported ? ' Экспорт' : ''}${method.directives.length > 0 ? ` [${method.directives.join(' ')}]` : ''}`,
            ),
          ].join('\n'),
        }],
      },
      async execute(args, exec) {
        try {
          const roots = rootsOf(exec)
          const file = resolveFile(roots, args.path)
          const doc = readDocument(file)
          return {
            path: doc.path,
            root: doc.root,
            lines: doc.lines,
            methods: doc.outline.methods.map((method) => ({
              name: method.name,
              kind: method.kind,
              directives: method.directives,
              exported: method.exported,
              startLine: method.startLine,
              endLine: method.endLine,
            })),
            regions: doc.outline.regions.map((region) => ({ name: region.name, startLine: region.startLine, endLine: region.endLine })),
          }
        } catch (error) {
          throw asToolError(error)
        }
      },
    },

    {
      name: 'bsl_read',
      description:
        'Прочитать фрагмент модуля 1С с номерами строк. Либо метод целиком (method), либо диапазон (startLine/endLine). '
        + 'Возвращает точный текст и версию фрагмента — её надо передать в bsl_edit как expect_version.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: 'Путь модуля.' },
          method: { type: 'string', description: 'Имя метода: читается метод целиком (с директивами и КонецПроцедуры).' },
          startLine: { type: 'integer', description: 'Первая строка диапазона (1-базная).' },
          endLine: { type: 'integer', description: 'Последняя строка диапазона включительно.' },
          maxLines: { type: 'integer', description: `Предел строк в ответе (по умолчанию ${READ_LINES_DEFAULT}, максимум ${READ_LINES_MAX}).` },
        },
        required: ['path'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string' },
            startLine: { type: 'integer' },
            endLine: { type: 'integer' },
            totalLines: { type: 'integer' },
            truncated: { type: 'boolean' },
            version: { type: 'string' },
            text: { type: 'string' },
          },
          required: ['path', 'startLine', 'endLine', 'text', 'version'],
        },
        render: (_args, value) => [{
          type: 'text',
          text: `${value.path} L${value.startLine}–L${value.endLine} (из ${value.totalLines}, версия ${value.version}${value.truncated ? ', обрезано' : ''})\n${value.text}`,
        }],
      },
      async execute(args, exec) {
        try {
          const file = resolveFile(rootsOf(exec), args.path)
          const doc = readDocument(file)
          let startLine = args.startLine
          let endLine = args.endLine
          if (typeof args.method === 'string' && args.method !== '') {
            const wanted = args.method.toLowerCase()
            const method = doc.outline.methods.find((entry) => entry.name.toLowerCase() === wanted)
            if (method === undefined) {
              throw new Error(`METHOD_NOT_FOUND: метод «${args.method}» не найден в ${doc.path}`)
            }
            startLine = method.startLine
            endLine = method.endLine
          }
          if (startLine === undefined) startLine = 1
          if (endLine === undefined) endLine = doc.lines
          const maxLines = Math.min(READ_LINES_MAX, Math.max(1, Number(args.maxLines ?? READ_LINES_DEFAULT)))
          const truncated = endLine - startLine + 1 > maxLines
          const boundedEnd = truncated ? startLine + maxLines - 1 : endLine
          const text = numberedSlice(doc.text, startLine, boundedEnd)
          return {
            path: doc.path,
            startLine,
            endLine: boundedEnd,
            totalLines: doc.lines,
            truncated,
            version: fingerprint(doc.text.split(/\r\n|\n/).slice(startLine - 1, boundedEnd).join(doc.eol)),
            text,
          }
        } catch (error) {
          throw asToolError(error)
        }
      },
    },

    {
      name: 'bsl_find',
      description:
        'Найти методы по имени во всей кодовой базе 1С (подстрока, без учёта регистра) или найти текст по строкам. '
        + 'Нужно, чтобы прочитать смежный код перед правкой.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', description: 'Имя метода или часть имени.' },
          text: { type: 'string', description: 'Вместо имени: искать произвольный текст по строкам модулей.' },
          limit: { type: 'integer', description: 'Максимум результатов (по умолчанию 20, максимум 100).' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            methods: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  path: { type: 'string' },
                  name: { type: 'string' },
                  kind: { type: 'string' },
                  startLine: { type: 'integer' },
                  endLine: { type: 'integer' },
                  exported: { type: 'boolean' },
                },
                required: ['path', 'name', 'startLine', 'endLine'],
              },
            },
            lines: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  path: { type: 'string' },
                  line: { type: 'integer' },
                  text: { type: 'string' },
                },
                required: ['path', 'line', 'text'],
              },
            },
            truncated: { type: 'boolean' },
          },
          required: ['methods', 'lines'],
        },
        render: (_args, value) => [{
          type: 'text',
          text: [
            ...value.methods.map((method) => `метод ${method.name} — ${method.path} L${method.startLine}–L${method.endLine}`),
            ...value.lines.map((hit) => `${hit.path}:${hit.line}: ${hit.text.trim().slice(0, 160)}`),
          ].join('\n') || 'ничего не найдено',
        }],
      },
      async execute(args, exec) {
        try {
          const roots = rootsOf(exec)
          const limit = Math.min(100, Math.max(1, Number(args.limit ?? 20)))
          if (typeof args.text === 'string' && args.text !== '') {
            const result = searchCodebase(roots, { query: args.text, limit })
            return { methods: [], lines: result.hits.map((hit) => ({ path: hit.path, line: hit.line, text: hit.text })), truncated: result.truncated }
          }
          if (typeof args.name !== 'string' || args.name.trim() === '') {
            throw new Error('ARGUMENT_REQUIRED: укажи name (имя метода) или text (текст для поиска)')
          }
          const hits = findMethods(roots, args.name, limit)
          return {
            methods: hits.map((hit) => ({
              path: hit.path,
              name: hit.name,
              kind: hit.kind,
              startLine: hit.startLine,
              endLine: hit.endLine,
              exported: hit.exported,
            })),
            lines: [],
            truncated: hits.length >= limit,
          }
        } catch (error) {
          throw asToolError(error)
        }
      },
    },
  ]

  tools.push({
    name: 'bsl_edit',
    description:
      'Правка модуля 1С строго внутри целевого фрагмента. old_string обязан встретиться ровно один раз внутри цели '
      + '(method или startLine/endLine), замена не может выйти за цель, а структура модуля (методы, области, КонецПроцедуры) '
      + 'должна сохраниться. Выход за цель — ошибка инструмента, а не молчаливая правка. '
      + 'expect_version — версия из bsl_read: если фрагмент изменился, правка отклоняется.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: 'Путь модуля.' },
        method: { type: 'string', description: 'Имя метода — цель ограничивается методом целиком.' },
        startLine: { type: 'integer', description: 'Первая строка цели (если целится не метод).' },
        endLine: { type: 'integer', description: 'Последняя строка цели включительно.' },
        old_string: { type: 'string', description: 'Заменяемый текст; должен встречаться ровно один раз внутри цели.' },
        new_string: { type: 'string', description: 'Новый текст.' },
        expect_version: { type: 'string', description: 'Версия фрагмента из bsl_read (необязательно, но защищает от гонок).' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          startLine: { type: 'integer' },
          endLine: { type: 'integer' },
          lineDelta: { type: 'integer' },
          version: { type: 'string' },
          removed: { type: 'array', items: { type: 'string' } },
          added: { type: 'array', items: { type: 'string' } },
        },
        required: ['path', 'startLine', 'endLine', 'version'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          `правка применена: ${value.path} L${value.startLine}–L${value.endLine} (${value.lineDelta >= 0 ? '+' : ''}${value.lineDelta} стр., новая версия ${value.version})`,
          ...value.removed.map((line) => `- ${line}`),
          ...value.added.map((line) => `+ ${line}`),
        ].join('\n'),
      }],
    },
    async execute(args, exec) {
      try {
        const file = resolveFile(rootsOf(exec), args.path)
        const doc = readDocument(file)
        let startLine = args.startLine
        let endLine = args.endLine
        let methodName = null
        if (typeof args.method === 'string' && args.method !== '') {
          const wanted = args.method.toLowerCase()
          const method = doc.outline.methods.find((entry) => entry.name.toLowerCase() === wanted)
          if (method === undefined) throw new Error(`METHOD_NOT_FOUND: метод «${args.method}» не найден в ${doc.path}`)
          startLine = method.startLine
          endLine = method.endLine
          methodName = method.name
        }
        if (startLine === undefined || endLine === undefined) {
          throw new Error('TARGET_REQUIRED: укажи method или startLine/endLine — правка без цели запрещена')
        }
        const result = applyGuardedEdit({
          text: doc.text,
          startLine,
          endLine,
          method: methodName,
          oldString: args.old_string,
          newString: args.new_string,
          expectVersion: typeof args.expect_version === 'string' && args.expect_version !== '' ? args.expect_version : null,
        })
        writeDocument(file.absolute, result.text, doc)
        return {
          path: doc.path,
          startLine: result.startLine,
          endLine: result.endLine,
          lineDelta: result.lineDelta,
          version: result.version,
          removed: result.diff.removed,
          added: result.diff.added,
        }
      } catch (error) {
        throw asToolError(error)
      }
    },
  })

  return tools
}
