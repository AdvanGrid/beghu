// A reporter that says whether WebKit ran, in one line at the run's end (and as a notice on the
// job's page in CI): how many of its specs passed, failed or were skipped. For months every one of them
// skipped, and a list of 900 lines didn't show it. A CI run in which WebKit was to run and
// nothing of it passed fails.
import type { FullResult, Reporter, Suite, TestCase } from "@playwright/test/reporter";

export default class WebKitRan implements Reporter {
  private tests: TestCase[] = [];

  onBegin(_config: unknown, suite: Suite): void {
    this.tests = suite.allTests().filter((t) => t.parent.project()?.use.browserName === "webkit");
  }

  async onEnd(result: FullResult): Promise<{ status?: FullResult["status"] } | void> {
    if (this.tests.length === 0) return;
    const n = (...outcomes: string[]) => this.tests.filter((t) => t.results.length > 0 && outcomes.includes(t.outcome())).length;
    const passed = n("expected", "flaky");
    const line = `WebKit (iOS Safari's engine) ran ${passed + n("unexpected")} of its ${this.tests.length} tests: ${passed} passed, ${n("unexpected")} failed, ${n("skipped")} skipped`;
    console.log(`\n${line}`);
    if (!process.env.CI) return;
    if (passed > 0) return void console.log(`::notice title=WebKit::${line}`);
    console.log(`::error title=WebKit::${line}`);
    return { status: result.status === "passed" ? "failed" : result.status };
  }
}
