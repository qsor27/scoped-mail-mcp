import { spawn } from "node:child_process";
import { join } from "node:path";

/**
 * Opens the Microsoft sign-in page in the default browser (replaces the `open` package).
 * Only Microsoft login URLs are launched. No shell is involved, so characters such as &
 * in the URL are passed through untouched.
 */
export function openSignInUrl(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.hostname !== "login.microsoftonline.com") {
    throw new Error(`Refusing to open unexpected sign-in URL host: ${parsed.hostname}`);
  }
  let cmd: string;
  let args: string[];
  if (process.platform === "win32") {
    cmd = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe");
    args = ["url.dll,FileProtocolHandler", url];
  } else if (process.platform === "darwin") {
    cmd = "open";
    args = [url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => {
    /* fall back to the printed URL */
  });
  child.unref();
}
