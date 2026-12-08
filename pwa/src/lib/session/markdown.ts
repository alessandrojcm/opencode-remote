import { Context, Effect, Layer } from "effect";
import DOMPurify from "dompurify";
import { Marked } from "marked";

const parser = new Marked({ async: false });

const tags = [
  "p",
  "br",
  "strong",
  "em",
  "del",
  "blockquote",
  "ul",
  "ol",
  "li",
  "pre",
  "code",
  "span",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

function sanitise(html: string, highlighted = false) {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: highlighted ? ["href", "title", "class", "style"] : ["href", "title", "class"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}

export class Markdown extends Context.Service<
  Markdown,
  {
    readonly render: (text: string) => Effect.Effect<string>;
  }
>()("@remote-opencode/pwa/Markdown") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const highlighter = yield* Effect.cached(
        Effect.tryPromise(() => import("./highlight.js")).pipe(
          Effect.flatMap((module) => module.createHighlighter),
        ),
      );

      const render = Effect.fn("Markdown.render")(
        function* (text: string) {
          const safe = sanitise(parser.parse(text, { async: false }));
          const template = document.createElement("template");
          template.innerHTML = safe;
          const blocks = template.content.querySelectorAll("pre > code");

          if (blocks.length === 0) return safe;
          const shiki = yield* highlighter;

          for (const block of blocks) {
            const language = block.className.replace("language-", "");
            const lang = shiki.getLoadedLanguages().includes(language) ? language : "text";

            const html = shiki.codeToHtml(block.textContent ?? "", {
              lang,
              themes: { light: "github-light", dark: "github-dark" },
              defaultColor: false,
            });

            const pre = block.parentElement;

            if (pre) pre.outerHTML = html;
          }

          // Highlight only already-sanitised code text; sanitise the final markup again.
          return sanitise(template.innerHTML, true);
        },
        Effect.orElseSucceed(() => ""),
      );

      return Markdown.of({ render });
    }),
  );
}
