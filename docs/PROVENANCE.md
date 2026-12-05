# Startup-entry provenance

This document defines the single classification rule for `provenance` and the filter for the default view. The implementation is in `../src/model/provenance.ts`.

## Rule

Take the first matching criterion in order:

1. A scheduled task whose task path starts with `\Microsoft\` is classified as `microsoft`.
2. An executable path under the system directory (`%SystemRoot%`, default `C:\Windows`), or beginning with `\SystemRoot\`, `%windir%`, or `%systemroot%`, is classified as `microsoft`.
3. An executable path under `C:\Windows\` is classified as `microsoft` even when `%SystemRoot%` points elsewhere.
4. An executable path under `C:\ProgramData\Microsoft\` is classified as `microsoft`.
5. No executable path is available: classified as `unknown`.
6. Everything else is classified as `third-party`.

Path comparison ignores case, forward slashes, and quotes. The rule deliberately does not trust vendor directory names or file signatures under `Program Files`: `C:\Program Files\WindowsApps\*`, `C:\Program Files\Microsoft GameInput\*`, and `C:\Program Files (x86)\Microsoft\*` therefore all classify as `third-party`; the rule prefers showing too much over hiding a third-party entry as a system entry.

## Default view

`view=notable` returns adopted items whose `provenance` is not `microsoft`, plus all user-registered managed items — managed objects are not filtered by provenance because registration itself expresses user intent, and an executable under the system directory is not hidden; `view=all` returns all items. Filtered `microsoft` adopted items remain in the data model, can be queried with `view=all`, and are not deleted. The default view therefore answers "what is running at startup that is not Windows itself", while built-in system entries no longer drown the list.
