// Source forms (docs/04 §1.3) and credential redaction in output (task 07 criterion 9).
import { describe, expect, test } from "vitest";
import { redactCredentials } from "../src/output.js";
import { CREDENTIALS_MESSAGE, classifySource } from "../src/source.js";

describe("classifySource", () => {
  test.each([
    ["https://github.com/jane/askfolio.git", "git"],
    ["HTTPS://github.com/jane/askfolio.git", "git"],
    ["ssh://git@github.com/jane/askfolio.git", "git"],
    ["ssh://github.com:2222/jane/askfolio.git", "git"],
    ["git@github.com:jane/billing-engine.git", "git"],
    ["../work/client-x", "local"],
    ["work/client-x", "local"],
    ["/home/jane/work/client-x", "local"],
    ["C:\\Users\\jane\\work\\client-x", "local"],
    ["C:/Users/jane/work/client-x", "local"],
    [".\\client-x", "local"],
  ])("%s is a %s source", (source, kind) => {
    expect(classifySource(source)).toMatchObject({ kind });
  });

  test.each([
    [
      "http://github.com/jane/x.git",
      'insecure source URL "http://github.com/jane/x.git": use https:// or ssh',
    ],
    ["https://jane:secret@github.com/jane/x.git", CREDENTIALS_MESSAGE],
    ["https://ghp_token@github.com/jane/x.git", CREDENTIALS_MESSAGE],
    ["ssh://git:secret@github.com/jane/x.git", CREDENTIALS_MESSAGE],
    ["git:secret@github.com:jane/x.git", CREDENTIALS_MESSAGE],
    ["git://github.com/jane/x.git", 'unrecognised source "git://github.com/jane/x.git"'],
    ["file:///tmp/x", 'unrecognised source "file:///tmp/x"'],
    ["github.com:jane/x.git", 'unrecognised source "github.com:jane/x.git"'],
    ["ext::sh -c touch% /tmp/pwned", 'unrecognised source "ext::sh -c touch% /tmp/pwned"'],
    ["-oProxyCommand=x@host:path", 'unrecognised source "-oProxyCommand=x@host:path"'],
    ["--upload-pack=x", 'unrecognised source "--upload-pack=x"'],
  ])("%s is refused", (source, message) => {
    expect(classifySource(source)).toEqual({ message });
  });
});

describe("redactCredentials", () => {
  test("removes passwords and https user information", () => {
    expect(redactCredentials("fatal: https://jane:hunter2@example.com/x.git")).toBe(
      "fatal: https://***@example.com/x.git",
    );
    expect(redactCredentials("cannot reach https://ghp_abc@github.com/x")).toBe(
      "cannot reach https://***@github.com/x",
    );
    expect(redactCredentials("ssh://git:pw@host/x and git://u:p@h/x")).toBe(
      "ssh://***@host/x and git://***@h/x",
    );
  });

  test("keeps ssh user names", () => {
    expect(redactCredentials("ssh://git@github.com/x git@github.com:jane/x.git")).toBe(
      "ssh://git@github.com/x git@github.com:jane/x.git",
    );
  });
});
