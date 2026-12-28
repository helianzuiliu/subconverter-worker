import { sub_process_wasm } from "@jat/subconverter-wasm/workers";

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return new Response("SubConverter WASM is running");
    }

    if (url.pathname === "/health") {
      return Response.json({
        status: "ok",
        engine: "subconverter-wasm"
      });
    }

    if (url.pathname === "/debug-origin") {
      const target = url.searchParams.get("url");

      if (!target) {
        return new Response("Missing url", { status: 400 });
      }

      const response = await fetch(target, {
        headers: {
          "User-Agent": "Clash.Meta",
          "Accept": "*/*",
          "Accept-Encoding": "identity"
        }
      });

      return new Response(
        JSON.stringify({
          status: response.status,
          server: response.headers.get("server"),
          contentType: response.headers.get("content-type"),
          body: (await response.text()).slice(0, 300)
        }, null, 2),
        {
          headers: {
            "Content-Type": "application/json"
          }
        }
      );
    }

    if (url.pathname !== "/sub") {
      return new Response("Not Found", { status: 404 });
    }

    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405
      });
    }

    try {
      const params = Object.fromEntries(
        url.searchParams.entries()
      );

      params["user-agent"] = "Clash.Meta";

      if (!params.url || !params.target) {
        return new Response("Missing url or target", {
          status: 400
        });
      }

      const raw = await sub_process_wasm(
        JSON.stringify(params)
      );

      let result;

      try {
        result = JSON.parse(raw);
        console.log("SubConverter diagnostics:", {
          statusCode: result.status_code,
          contentType: result.content_type,
          contentLength: result.content?.length ?? 0,
          hasProxies: result.content?.includes("proxies:") ?? false,
          hasNoNodesError:
            result.content?.includes("No nodes were found!") ?? false
        });
      } catch {
        console.error("WASM returned invalid JSON");

        return new Response("Invalid WASM response", {
          status: 502
        });
      }

      if (
        typeof result !== "object" ||
        result === null ||
        typeof result.status_code !== "number"
      ) {
        console.error("WASM returned unexpected result");

        return new Response("Invalid WASM result structure", {
          status: 502
        });
      }



      if (result.status_code !== 200) {
        console.error(
          "SubConverter returned status:",
          result.status_code
        );

        return new Response(
          result.content ?? "Conversion failed",
          {
            status: result.status_code >= 400
              ? result.status_code
              : 502,
            headers: {
              "Content-Type":
                result.content_type || "text/plain;charset=UTF-8"
            }
          }
        );
      }

      return new Response(result.content, {
        status: 200,
        headers: {
          "Content-Type":
            result.content_type || "text/plain;charset=UTF-8",
          ...result.headers
        }
      });

    } catch (error) {
      // 不打印请求 URL，避免泄露机场订阅 Token
      console.error("WASM execution failed:", {
        name: error?.name ?? "UnknownError",
        message: error?.message ?? String(error),
        stack: error?.stack ?? "No stack available"
      });

      return new Response("WASM execution failed. Check Worker logs.", {
        status: 500
      });
    }
  }
};