import { logger } from "../lib/logger";
import { createSearchConsoleCanonicalMonitor } from "./searchConsoleCanonicalMonitor";
import { searchConsoleCanonicalMonitorStore } from "./searchConsoleCanonicalMonitorState";
import {
  getSearchConsoleCanonicalSnapshots,
  SEARCH_CONSOLE_CANONICAL_MONITOR_URLS,
} from "./searchConsole";

const monitor = createSearchConsoleCanonicalMonitor({
  urls: SEARCH_CONSOLE_CANONICAL_MONITOR_URLS,
  store: searchConsoleCanonicalMonitorStore,
  inspectPages: getSearchConsoleCanonicalSnapshots,
  onError: (message) => logger.warn({ message }, "Search Console canonical monitor issue"),
});

export function startSearchConsoleCanonicalMonitor(): () => void {
  return monitor.start();
}

export function getSearchConsoleCanonicalMonitorStatus() {
  return monitor.getStatus();
}
