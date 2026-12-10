// Finding words on the SRI page that is open. Matches are marked with
// highlights laid over the page, never by changing it, so that notes being
// typed into are still read back exactly as they stand. A match may run
// across bold words and the like, but not from one line into the next, and
// blank space counts as one space however much of it there is. An artifact
// is shown by a page of its own, which is asked, through the main process,
// to do the finding itself: code here cannot reach into that page.

import {type Html, html} from "../../../common/html.ts";

const most = 3000; // More matches than this are neither marked nor counted

export const findBar: Html = html`<div class="sri-find" role="search" hidden>
  <input
    class="sri-find-input"
    type="text"
    autocomplete="off"
    spellcheck="false"
    placeholder="Find on this page"
    aria-label="Find on this page"
  />
  <span class="sri-find-count" role="status"></span>
  <button
    class="sri-find-step"
    data-find="previous"
    title="Previous match (Shift+Enter)"
    aria-label="Previous match"
  >
    ↑
  </button>
  <button
    class="sri-find-step"
    data-find="next"
    title="Next match (Enter)"
    aria-label="Next match"
  >
    ↓
  </button>
  <button
    class="sri-find-step"
    data-find="close"
    title="Close (Esc)"
    aria-label="Close find"
  >
    ×
  </button>
</div>`;

// A character as it is compared: in lower case, where that is still one
// character, so that every character of the text compared is one of the
// page's.
function folded(character: string): string {
  const lower = character.toLowerCase();
  return lower.length === 1 ? lower : character;
}

// Words as they are compared: lower case, blank space as single spaces.
function comparable(words: string): string {
  return [...words.replaceAll(/\s+/gv, " ")]
    .map((character) => folded(character))
    .join("");
}

// Text that is on the page without being shown, or that belongs to a page
// of its own.
function unseen(element: Element): boolean {
  return (
    element.closest("script, style, textarea, select, webview, [hidden]") !==
      null ||
    ("checkVisibility" in element && !element.checkVisibility())
  );
}

// Where a match is on the screen; undefined in a document that has no
// layout to ask, as the stand-in the tests run in.
function placeOf(range: Range): DOMRect | undefined {
  return typeof (range as Partial<Range>).getBoundingClientRect === "function"
    ? range.getBoundingClientRect()
    : undefined;
}

// Whether the page an artifact is read in shows a PDF, which cannot find
// words: asked to, it never answers.
function isPdf(reader: Element): boolean {
  return /\.pdf(?:[#?]|$)/iv.test(reader.getAttribute("src") ?? "");
}

export type AskPage = (
  words: string,
  step: "new" | "next" | "previous" | "stop",
) => void;

export class SriFind {
  private readonly bar: HTMLElement;
  private readonly scope: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly watcher: MutationObserver | undefined;
  private readonly askPage: AskPage;
  // The artifact pages already listened to for what they find.
  private readonly asked = new WeakSet<Element>();
  private ranges: Range[] = [];
  private current = -1; // Which match one is at; -1 if there is none
  private more = false; // There are more matches than are marked

  // `bar` is the find bar as written above, `scope` the part of the page
  // that is searched and scrolled, and `askPage` has an artifact's own
  // page find words: anew, the next or previous match, or no more.
  constructor(bar: HTMLElement, scope: HTMLElement, askPage: AskPage) {
    this.bar = bar;
    this.scope = scope;
    this.askPage = askPage;
    this.input = bar.querySelector(".sri-find-input")!;
    this.count = bar.querySelector(".sri-find-count")!;
    const view = scope.ownerDocument.defaultView;
    // The page changes under the bar: it is drawn again, or typed into.
    this.watcher = view
      ? new view.MutationObserver(() => {
          this.search(false);
        })
      : undefined;
    this.input.addEventListener("input", () => {
      this.search(true);
    });
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.step(event.shiftKey ? -1 : 1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        this.hide();
      }
    });
    bar.addEventListener("click", (event) => {
      const action =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-find]")?.dataset.find
          : undefined;
      if (action === "close") {
        this.hide();
      } else if (action !== undefined) {
        this.step(action === "previous" ? -1 : 1);
      }
    });
  }

  private get reader(): Electron.WebviewTag | null {
    return this.scope.querySelector<Electron.WebviewTag>("webview.sri-reader");
  }

  private get highlights(): HighlightRegistry | undefined {
    const view = this.scope.ownerDocument.defaultView;
    return view && "CSS" in view && "highlights" in view.CSS
      ? view.CSS.highlights
      : undefined;
  }

  private say(words: string): void {
    this.count.textContent = words;
  }

  private clear(): void {
    this.highlights?.delete("sri-find");
    this.highlights?.delete("sri-find-current");
  }

  // The line a piece of text is set in: its nearest surrounding element
  // that is not laid out within a line itself.
  private lineOf(element: Element, known: Map<Element, Element>): Element {
    const view = this.scope.ownerDocument.defaultView;
    const withinLine = (one: Element): boolean =>
      view !== null &&
      /^inline|^contents$/v.test(view.getComputedStyle(one).display);
    let line = known.get(element);
    if (line === undefined) {
      line = element;
      while (
        line !== this.scope &&
        line.parentElement !== null &&
        withinLine(line)
      ) {
        line = line.parentElement;
      }

      known.set(element, line);
    }

    return line;
  }

  // Every place the words occur in what is shown, in the page's order.
  private matches(needle: string): Range[] {
    const {ownerDocument} = this.scope;
    const lines = new Map<Element, Element>();
    const found: Range[] = [];
    // The text of the line being read, and for each character of it the
    // piece of the page and the place in that piece it came from.
    let line: Element | undefined;
    let text: string[] = [];
    let from: Array<[Node, number]> = [];
    const finish = (): void => {
      const whole = text.join("");
      let at = whole.indexOf(needle);
      while (at !== -1 && found.length < most) {
        const [first, start] = from[at]!;
        const [last, end] = from[at + needle.length - 1]!;
        const range = ownerDocument.createRange();
        range.setStart(first, start);
        range.setEnd(last, end + 1);
        found.push(range);
        at = whole.indexOf(needle, at + needle.length);
      }

      text = [];
      from = [];
    };

    const walker = ownerDocument.createTreeWalker(this.scope, 4); // Text only
    let node = walker.nextNode();
    while (node !== null && found.length < most) {
      const parent = node.parentElement;
      if (parent !== null && !unseen(parent)) {
        const within = this.lineOf(parent, lines);
        if (within !== line) {
          finish();
          line = within;
        }

        // Place by place, as places in a piece of the page are counted.
        const piece = node.nodeValue ?? "";
        for (let index = 0; index < piece.length; index++) {
          const character = piece.charAt(index);
          if (character.trim() !== "") {
            text.push(folded(character));
            from.push([node, index]);
          } else if (text.at(-1) !== " ") {
            text.push(" ");
            from.push([node, index]);
          }
        }
      }

      node = walker.nextNode();
    }

    finish();
    this.more = found.length >= most;
    return found;
  }

  // The first match at or below the top of what is in view, so that
  // finding starts from where one is reading.
  private firstInView(): number {
    const {top} = this.scope.getBoundingClientRect();
    const index = this.ranges.findIndex(
      (range) => (placeOf(range)?.bottom ?? Infinity) > top,
    );
    return Math.max(index, 0);
  }

  // Marks every match and, apart, the one one is at.
  private mark(): void {
    const view = this.scope.ownerDocument.defaultView;
    const at = this.ranges[this.current];
    if (view && at && this.highlights && "Highlight" in view) {
      const now = new view.Highlight(at);
      now.priority = 1;
      this.highlights.set("sri-find", new view.Highlight(...this.ranges));
      this.highlights.set("sri-find-current", now);
    }

    this.say(
      `${this.current + 1} of ${this.ranges.length}${this.more ? "+" : ""}`,
    );
  }

  // Brings the match one is at into view, if it is not.
  private reveal(): void {
    const at = this.ranges[this.current];
    if (at === undefined) {
      return;
    }

    const match = placeOf(at);
    if (match === undefined) {
      at.startContainer.parentElement?.scrollIntoView({block: "center"});
      return;
    }

    const box = this.scope.getBoundingClientRect();
    if (match.top < box.top + 12 || match.bottom > box.bottom - 12) {
      this.scope.scrollTop += match.top - box.top - box.height / 3;
    }
  }

  // An artifact's own page does the finding; `found` hears how it went.
  private askReader(reader: Electron.WebviewTag, fresh: boolean): void {
    let anew = fresh;
    if (!this.asked.has(reader)) {
      this.asked.add(reader);
      anew = true;
      // Asked before it has loaded, it is asked again once it has.
      reader.addEventListener("dom-ready", () => {
        if (this.open) {
          this.search(true);
        }
      });
    }

    const words = this.input.value;
    if (isPdf(reader)) {
      this.say(words === "" ? "" : "Cannot search a PDF here");
    } else if (anew) {
      this.say("");
      this.askPage(words, words === "" ? "stop" : "new");
    }
  }

  // Finds what is typed in the bar. `fresh` when the words themselves
  // changed, so that one starts from the first match in view; otherwise
  // the page changed under the same words, and one stays where one was.
  private search(fresh: boolean): void {
    const {reader} = this;
    this.clear();
    if (reader) {
      this.ranges = [];
      this.current = -1;
      this.askReader(reader, fresh);
      return;
    }

    const needle = comparable(this.input.value);
    this.ranges = needle === "" ? [] : this.matches(needle);
    if (this.ranges.length === 0) {
      this.current = -1;
      this.say(needle === "" ? "" : "No matches");
      return;
    }

    this.current = fresh
      ? this.firstInView()
      : Math.min(Math.max(this.current, 0), this.ranges.length - 1);
    this.mark();
    if (fresh) {
      this.reveal();
    }
  }

  get open(): boolean {
    return this.bar.hidden === false;
  }

  // Shows the bar, ready to type in, with what was last looked for.
  show(): void {
    this.bar.hidden = false;
    this.watcher?.observe(this.scope, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    this.input.focus();
    this.input.select();
    this.search(true);
  }

  hide(): void {
    if (!this.open) {
      return;
    }

    this.bar.hidden = true;
    this.watcher?.disconnect();
    this.clear();
    this.ranges = [];
    this.current = -1;
    if (this.reader && !isPdf(this.reader)) {
      this.askPage("", "stop");
    }

    this.scope.focus();
  }

  // What an artifact's own page found: how many, and which one it is at.
  found(matches: number, at: number): void {
    if (this.open && this.reader) {
      this.say(matches === 0 ? "No matches" : `${at} of ${matches}`);
      // Finding takes the caret into the artifact's page; typing in the
      // bar goes on in the bar.
      this.input.focus();
    }
  }

  // Goes to the next match, or with -1 to the one before, round and round.
  step(direction: 1 | -1): void {
    const {reader} = this;
    if (reader) {
      if (this.input.value !== "" && !isPdf(reader)) {
        this.askPage(this.input.value, direction === 1 ? "next" : "previous");
      }

      return;
    }

    if (this.ranges.length > 0) {
      this.current =
        (this.current + direction + this.ranges.length) % this.ranges.length;
      this.mark();
      this.reveal();
    }
  }
}
