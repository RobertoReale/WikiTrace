// web-ext ships no types; this declares the one call scripts/lint-firefox.mjs makes.
declare module 'web-ext' {
  interface LintFinding {
    code: string;
    message: string;
    file?: string;
    line?: number;
  }

  interface LintResult {
    errors: LintFinding[];
    warnings: LintFinding[];
    notices: LintFinding[];
  }

  const webExt: {
    cmd: {
      lint(
        params: { sourceDir: string; output?: 'text' | 'json' | 'none'; selfHosted?: boolean },
        options?: { shouldExitProgram?: boolean },
      ): Promise<LintResult>;
    };
  };
  export default webExt;
}
