import type { ServerResponse } from "node:http";
import type { PhotoKeywordCompletion, PhotoKeywordResult } from "../../contract/photo-keywords.js";

export class PhotoKeywordEvents {
  private readonly clients = new Set<ServerResponse>();

  connect(res: ServerResponse): void {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" });
    res.write(": connected\n\n");
    this.clients.add(res);
    res.once("close", () => this.clients.delete(res));
  }

  keywords(result: PhotoKeywordResult): void { this.emit("keywords", result); }
  complete(result: PhotoKeywordCompletion): void { this.emit("complete", result); }

  close(): void {
    for (const res of this.clients) res.end();
    this.clients.clear();
  }

  private emit(event: string, value: PhotoKeywordCompletion | PhotoKeywordResult): void {
    const message = `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
    for (const res of this.clients) {
      if (res.writableLength > 256 * 1024) res.destroy();
      else res.write(message);
    }
  }
}
