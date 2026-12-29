// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Messages the way real mail programs write them, and break them: one small
 * set every mail source is run against. Each is RFC 5322 bytes, with the
 * files a reader should get out of it.
 */

/** A file a message carries, and the very bytes a reader must end up with. */
export interface OddFile {
  /** The name as a person sees it. */
  filename: string;
  bytes: Buffer;
}

export interface OddMail {
  name: string;
  raw: Buffer;
  pictures: OddFile[];
  pdfs: OddFile[];
}

const LINE = "\r\n";

/** Bytes that start like a file of this kind and are the same on every run. */
function fileBytes(head: string, label: string, size: number): Buffer {
  const body = Buffer.alloc(size, 0);
  body.write(head, 0, "latin1");
  body.write(label, 16, "utf8");
  for (let at = 80; at < size; at++) body[at] = (at * 31 + label.length * 7) & 0xff;
  return body;
}

const jpeg = (label: string, size = 9000) => fileBytes("\xff\xd8\xff\xe0", label, size);
const png = (label: string, size = 9000) => fileBytes("\x89PNG\r\n\x1a\n", label, size);
const heic = (label: string, size = 9000) => fileBytes("\0\0\0\x18ftypheic", label, size);
const pdf = (label: string, size = 9000) => fileBytes("%PDF-1.7\n", label, size);

function base64(bytes: Buffer): string {
  return (bytes.toString("base64").match(/.{1,76}/g) ?? []).join(LINE);
}

/** One part: its header lines, then its body as given. */
function part(headers: string[], body: string): string {
  return [...headers, "", body].join(LINE);
}

function attached(type: string, disposition: string, bytes: Buffer): string {
  return part(
    [
      `Content-Type: ${type}`,
      `Content-Disposition: ${disposition}`,
      "Content-Transfer-Encoding: base64",
    ],
    base64(bytes),
  );
}

function multipart(kind: string, boundary: string, parts: string[], closed = true): string {
  return part(
    [`Content-Type: multipart/${kind}; boundary="${boundary}"`],
    [
      ...parts.flatMap((one) => [`--${boundary}`, one]),
      ...(closed ? [`--${boundary}--`] : []),
    ].join(LINE) + LINE,
  );
}

const text = (body: string) => part(["Content-Type: text/plain; charset=utf-8"], body);
const html = (body: string) => part(["Content-Type: text/html; charset=utf-8"], body);

export function oddMails(options: { huge?: boolean } = {}): OddMail[] {
  let count = 0;
  const mail = (
    name: string,
    body: string,
    files: { pictures?: [string, Buffer][]; pdfs?: [string, Buffer][] } = {},
    extraHeaders: string[] = [],
  ): OddMail => {
    count++;
    const day = String((count % 27) + 1).padStart(2, "0");
    const named = (list: [string, Buffer][] = []) =>
      list.map(([filename, bytes]) => ({ filename, bytes }));
    return {
      name,
      raw: Buffer.from(
        [
          'From: "Maya Reeves" <maya@example.com>',
          'To: "Jamie Lopez" <jamie@example.org>',
          `Subject: ${name}`,
          `Date: ${day} Mar 2026 09:00:00 +0000`,
          `Message-ID: <odd-${count}@example.com>`,
          "MIME-Version: 1.0",
          ...extraHeaders,
          body,
        ].join(LINE),
        "utf8",
      ),
      pictures: named(files.pictures),
      pdfs: named(files.pdfs),
    };
  };
  /** A message of one line of text and these parts. */
  const mixed = (...parts: string[]) => multipart("mixed", "mixed", [text("Hello."), ...parts]);

  const inline = png("inline");
  const phone = heic("phone");
  const forwarded = jpeg("forwarded");
  const forwardedPdf = pdf("forwarded");
  const contract = pdf("contract");
  const bare = jpeg("bare");
  const mistyped = png("mistyped");
  const twinA = jpeg("twin A");
  const twinB = jpeg("twin B");
  const printed = Buffer.from("\xff\xd8\xff\xe0 quoted = printable".padEnd(6000, "x"), "latin1");
  const cut = jpeg("cut short");
  const cutText = base64(cut).slice(0, 6001);
  const whole = jpeg("whole message");
  const unclosed = jpeg("unclosed");
  const names: [label: string, contentType: string, disposition: string, shown: string][] = [
    [
      "encoded word",
      'image/jpeg; name="=?UTF-8?B?w6l0w6kucGhvdG8uanBn?="',
      'attachment; filename="=?UTF-8?B?w6l0w6kucGhvdG8uanBn?="',
      "été.photo.jpg",
    ],
    ["RFC 2231", "image/jpeg", "attachment; filename*=UTF-8''%C3%BCber%20uns.jpg", "über uns.jpg"],
    [
      "RFC 2231 in pieces",
      "image/jpeg",
      `attachment; filename*0*=UTF-8''%E6%97%A5%E6%9C%AC;${LINE} filename*1="-photo.jpg"`,
      "日本-photo.jpg",
    ],
    [
      "raw UTF-8",
      'image/jpeg; name="наш дом.jpg"',
      'attachment; filename="наш дом.jpg"',
      "наш дом.jpg",
    ],
  ];

  const mails = [
    mail("Only text", text("Nothing attached.")),
    mail(
      "Picture in the body",
      multipart("related", "rel", [
        multipart("alternative", "alt", [
          text("See the picture."),
          html('<p>See <img src="cid:pic1@example.com"></p>'),
        ]),
        part(
          [
            'Content-Type: image/png; name="screenshot.png"',
            "Content-ID: <pic1@example.com>",
            'Content-Disposition: inline; filename="screenshot.png"',
            "Content-Transfer-Encoding: base64",
          ],
          base64(inline),
        ),
      ]),
      { pictures: [["screenshot.png", inline]] },
    ),
    mail(
      "HEIC sent as unknown bytes",
      mixed(
        attached(
          'application/octet-stream; name="IMG_0001.HEIC"',
          'attachment; filename="IMG_0001.HEIC"',
          phone,
        ),
      ),
      { pictures: [["IMG_0001.HEIC", phone]] },
    ),
    mail(
      "Forwarded message",
      mixed(
        part(
          ["Content-Type: message/rfc822", 'Content-Disposition: attachment; filename="fwd.eml"'],
          [
            "From: david@example.org",
            "To: maya@example.com",
            "Subject: The original",
            "Date: 01 Mar 2026 08:00:00 +0000",
            "MIME-Version: 1.0",
            multipart("mixed", "inner", [
              text("The original text."),
              attached(
                'image/jpeg; name="inside.jpg"',
                'attachment; filename="inside.jpg"',
                forwarded,
              ),
              attached(
                'application/pdf; name="inside.pdf"',
                'attachment; filename="inside.pdf"',
                forwardedPdf,
              ),
            ]),
          ].join(LINE),
        ),
      ),
      { pictures: [["inside.jpg", forwarded]], pdfs: [["inside.pdf", forwardedPdf]] },
    ),
    mail(
      "PDF sent as unknown bytes",
      mixed(
        attached(
          'application/octet-stream; name="contract.pdf"',
          'attachment; filename="contract.pdf"',
          contract,
        ),
      ),
      { pdfs: [["contract.pdf", contract]] },
    ),
    mail(
      "No extension",
      mixed(attached('image/jpeg; name="scan"', 'attachment; filename="scan"', bare)),
      { pictures: [["scan", bare]] },
    ),
    mail(
      "PNG called JPEG",
      mixed(attached('image/jpeg; name="chart.png"', 'attachment; filename="chart.png"', mistyped)),
      { pictures: [["chart.png", mistyped]] },
    ),
    ...names.map(([label, type, disposition, shown]) => {
      const bytes = jpeg(label);
      return mail(`Name as ${label}`, mixed(attached(type, disposition, bytes)), {
        pictures: [[shown, bytes]],
      });
    }),
    mail(
      "Quoted-printable picture",
      mixed(
        part(
          [
            'Content-Type: image/jpeg; name="qp.jpg"',
            'Content-Disposition: attachment; filename="qp.jpg"',
            "Content-Transfer-Encoding: quoted-printable",
          ],
          (
            printed
              .toString("latin1")
              .replace(/[=\x80-\xff]/g, (c) => `=${c.charCodeAt(0).toString(16).toUpperCase()}`)
              .match(/(?:=[0-9A-F]{2}|.){1,24}/g) ?? []
          ).join(`=${LINE}`),
        ),
      ),
      { pictures: [["qp.jpg", printed]] },
    ),
    mail(
      "Base64 cut short",
      mixed(
        part(
          [
            'Content-Type: image/jpeg; name="cut.jpg"',
            'Content-Disposition: attachment; filename="cut.jpg"',
            "Content-Transfer-Encoding: base64",
          ],
          cutText,
        ),
      ),
      { pictures: [["cut.jpg", Buffer.from(cutText.replace(/\s/g, ""), "base64")]] },
    ),
    mail(
      "Two files with one name",
      mixed(
        attached('image/jpeg; name="photo.jpg"', 'attachment; filename="photo.jpg"', twinA),
        attached('image/jpeg; name="photo.jpg"', 'attachment; filename="photo.jpg"', twinB),
      ),
      {
        pictures: [
          ["photo.jpg", twinA],
          ["photo.jpg", twinB],
        ],
      },
    ),
    mail(
      "Empty picture",
      mixed(
        attached(
          'image/png; name="empty.png"',
          'attachment; filename="empty.png"',
          Buffer.alloc(0),
        ),
      ),
    ),
    mail(
      "The message is the picture",
      attached('image/jpeg; name="only.jpg"', 'attachment; filename="only.jpg"', whole),
      { pictures: [["only.jpg", whole]] },
    ),
    mail(
      "Never closed",
      multipart(
        "mixed",
        "open",
        [
          text("The end is missing."),
          attached('image/jpeg; name="last.jpg"', 'attachment; filename="last.jpg"', unclosed),
        ],
        false,
      ),
      { pictures: [["last.jpg", unclosed]] },
    ),
  ];
  if (options.huge) {
    const large = jpeg("large", 12 * 1024 * 1024);
    const tooLarge = jpeg("too large", 40 * 1024 * 1024);
    mails.push(
      mail(
        "Large picture",
        mixed(attached('image/jpeg; name="large.jpg"', 'attachment; filename="large.jpg"', large)),
        { pictures: [["large.jpg", large]] },
      ),
      mail(
        "Picture over the limit",
        mixed(attached('image/jpeg; name="over.jpg"', 'attachment; filename="over.jpg"', tooLarge)),
      ),
    );
  }
  return mails;
}
