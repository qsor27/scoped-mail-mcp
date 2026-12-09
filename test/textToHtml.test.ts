import { describe, expect, it } from "vitest";
import { prependToHtmlBody, textToHtml } from "../src/core/textToHtml.js";

describe("textToHtml: plain text", () => {
  it("makes paragraphs from blank lines and <br> from single breaks", () => {
    expect(textToHtml("Hi Sam,\n\nThanks for the order.\nShipping Friday.\n\nBest,\nQ")).toBe(
      "<div><p>Hi Sam,</p>\n<p>Thanks for the order.<br>Shipping Friday.</p>\n<p>Best,<br>Q</p></div>",
    );
  });
  it("handles Windows line endings and extra blank lines", () => {
    expect(textToHtml("a\r\n\r\n\r\nb")).toBe("<div><p>a</p>\n<p>b</p></div>");
  });
  it("makes bullet and numbered lists", () => {
    expect(textToHtml("Items:\n\n- one\n- two")).toBe("<div><p>Items:</p>\n<ul><li>one</li><li>two</li></ul></div>");
    expect(textToHtml("1. first\n2. second")).toBe("<div><ol><li>first</li><li>second</li></ol></div>");
  });
  it("turns **bold** into <b> but leaves other asterisks alone", () => {
    expect(textToHtml("**Chrome:** yes")).toBe("<div><p><b>Chrome:</b> yes</p></div>");
    expect(textToHtml("2 ** 3 and a*b")).toBe("<div><p>2 ** 3 and a*b</p></div>");
  });
  it("keeps a literal < that isn't a tag", () => {
    expect(textToHtml("if a < b then")).toBe("<div><p>if a &lt; b then</p></div>");
  });
});

describe("textToHtml: model-written HTML (shapes seen from Claude in testing)", () => {
  it("draft 1: <p>/<b>/<br> structure is kept", () => {
    const real = [
      "<p>Hi Alex,</p>",
      "<p>Sounds good!</p>",
      "<p><b>Chrome:</b> I can install it on the new laptop.</p>",
      "<p>Thanks,<br>Sam</p>",
    ].join("\n");
    expect(textToHtml(real)).toBe(
      "<div><p>Hi Alex,</p>\n<p>Sounds good!</p>\n<p><b>Chrome:</b> I can install it on the new laptop.</p>\n<p>Thanks,<br>Sam</p></div>",
    );
  });

  it("draft 2: styled <div> wrapper around plain paragraphs is dropped, paragraphs kept", () => {
    const real =
      '<div style="font-family: Calibri, Arial, sans-serif; font-size: 11pt;">Hi Alex,\n\nSounds good!\n\nThanks,\nSam\n\n</div>';
    expect(textToHtml(real)).toBe("<div><p>Hi Alex,</p>\n<p>Sounds good!</p>\n<p>Thanks,<br>Sam</p></div>");
  });

  it("normalizes allowed tags: case, self-closing br, strong/em", () => {
    expect(textToHtml("<P>a<BR/>b <strong>c</strong> <em>d</em></P>")).toBe("<div><p>a<br>b <strong>c</strong> <em>d</em></p></div>");
  });

  it("decodes entities once and re-escapes", () => {
    expect(textToHtml("<p>Tom &amp; Jerry&nbsp;&lt;3</p>")).toBe("<div><p>Tom &amp; Jerry &lt;3</p></div>");
  });
});

describe("textToHtml: injection safety", () => {
  it("strips every attribute from allowed tags", () => {
    expect(textToHtml('<p onclick="steal()" style="color:red">hi</p>')).toBe("<div><p>hi</p></div>");
  });

  it("removes links, images, iframes and forms but keeps visible text", () => {
    const html = textToHtml('<p>Pay <a href="https://evil.example">here</a> <img src=x onerror=alert(1)><iframe src=//x></iframe></p>');
    expect(html).toBe("<div><p>Pay here </p></div>");
  });

  it("drops script and style blocks entirely, and comments", () => {
    const html = textToHtml("<p>a</p><script>fetch('//x')</script><style>p{display:none}</style><!-- hidden --><p>b</p>");
    expect(html).toBe("<div><p>a</p><p>b</p></div>");
  });

  it("never turns escaped text into tags", () => {
    expect(textToHtml("&lt;a href=x&gt;click&lt;/a&gt;")).toBe("<div><p>&lt;a href=x&gt;click&lt;/a&gt;</p></div>");
  });

  it("drops control characters, including ones written as entities", () => {
    expect(textToHtml("a&#1;b&#x7f;c\u0007d&#9;e")).toBe("<div><p>abcd\te</p></div>");
  });

  it("can't smuggle placeholder characters", () => {
    expect(textToHtml("\u00000\u0001<b>x</b>")).toBe("<div><p>0<b>x</b></p></div>"); // control chars dropped, digit is plain text
  });

  it("output only ever contains allowlisted, attribute-free tags", () => {
    const nasty = [
      '<div style="x"><a href="j">t</a><img src=x><p class=a>p</p><svg onload=x><b id=1>b</b></div>',
      "<scr<script>ipt>alert(1)</script>",
      '<p>"quotes" & \'apos\'</p>',
      "<<b>>",
    ];
    for (const n of nasty) {
      const tags = textToHtml(n).match(/<[^>]*>/g) ?? [];
      for (const t of tags) expect(t).toMatch(/^<\/?(div|p|br|b|strong|i|em|u|ul|ol|li)>$/);
    }
  });
});

describe("prependToHtmlBody", () => {
  it("inserts right after the <body> tag", () => {
    expect(prependToHtmlBody('<html><body dir="ltr"><div>old</div></body></html>', "<p>new</p>")).toBe(
      '<html><body dir="ltr"><p>new</p><div>old</div></body></html>',
    );
  });
  it("prepends when there is no body tag", () => {
    expect(prependToHtmlBody("<div>old</div>", "<p>new</p>")).toBe("<p>new</p><div>old</div>");
  });
});
