import {
  admin_write_file,
  init_settings_wasm,
  initialize_subconverter_webapp,
  sub_process_wasm,
} from "@jat/subconverter-wasm/workers";

const embeddedSettings = `common:
  enable_insert: false
  prepend_insert_url: false
  exclude_remarks: []
  include_remarks: []
  enable_filter: false
  filter_script: ""
  base_path: ""
  proxy_config: SYSTEM
  proxy_ruleset: SYSTEM
  proxy_subscription: NONE
node_pref:
  sort_flag: false
  filter_deprecated_nodes: false
  append_sub_userinfo: true
  clash_use_new_field_name: true
  clash_proxies_style: flow
  clash_proxy_groups_style: block
  singbox_add_clash_modes: true
userinfo:
  stream_rule: []
  time_rule: []
`;

let initialization;

function initializeEngine() {
  if (!initialization) {
    initialization = (async () => {
      try {
        await initialize_subconverter_webapp();
      } catch (error) {
        console.warn("WASM default settings unavailable, using embedded settings");
        await admin_write_file("pref.yml", embeddedSettings);
        await init_settings_wasm("pref.yml");
      }
    })().catch((error) => {
      initialization = undefined;
      throw error;
    });
  }

  return initialization;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return new Response("SubConverter WASM is running");
    }

    if (url.pathname === "/health") {
      return Response.json({
        status: "ok",
        engine: "subconverter-wasm",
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
          Accept: "*/*",
        },
      });
      const body = await response.text();

      return new Response(
        JSON.stringify(
          {
            status: response.status,
            contentType: response.headers.get("content-type"),
            contentLength: new TextEncoder().encode(body).length,
            hasProxies: /^\s*proxies:\s*$/m.test(body),
          },
          null,
          2,
        ),
        {
          headers: {
            "Content-Type": "application/json",
          },
        },
      );
    }

    if (url.pathname !== "/sub") {
      return new Response("Not Found", { status: 404 });
    }

    if (request.method !== "GET") {
      return new Response("Method Not Allowed", {
        status: 405,
      });
    }

    let stage = "parameters";
    try {
      const params = Object.fromEntries(url.searchParams.entries());

      if (!params.url || !params.target) {
        return new Response("Missing url or target", {
          status: 400,
        });
      }

      params.request_headers = {
        "User-Agent": "Clash.Meta",
        Accept: "*/*",
      };

      stage = "initialization";
      await initializeEngine();
      stage = "conversion";
      const raw = await sub_process_wasm(JSON.stringify(params));

      let result;

      try {
        result = JSON.parse(raw);
        console.log("SubConverter diagnostics:", {
          statusCode: result.status_code,
          contentType: result.content_type,
          contentLength: result.content?.length ?? 0,
          hasProxies: result.content?.includes("proxies:") ?? false,
          hasNoNodesError: result.content?.includes("No nodes were found!") ?? false,
        });
      } catch {
        console.error("WASM returned invalid JSON");

        return new Response("Invalid WASM response", {
          status: 502,
        });
      }

      if (typeof result !== "object" || result === null || typeof result.status_code !== "number") {
        console.error("WASM returned unexpected result");

        return new Response("Invalid WASM result structure", {
          status: 502,
        });
      }

      if (result.status_code !== 200) {
        console.error("SubConverter returned status:", result.status_code);

        const message = result.content?.includes("No nodes were found!")
          ? "No nodes were found in the subscription."
          : "Conversion failed.";

        return new Response(message, {
          status: result.status_code >= 400 ? result.status_code : 502,
          headers: {
            "Content-Type": result.content_type || "text/plain;charset=UTF-8",
          },
        });
      }

      return new Response(result.content, {
        status: 200,
        headers: {
          "Content-Type": result.content_type || "text/plain;charset=UTF-8",
          ...result.headers,
        },
      });
    } catch (error) {
      // 不打印请求 URL，避免泄露机场订阅 Token
      const errorText = typeof error === "string" ? error : error?.message ?? "";
      const category = /settings file/i.test(errorText)
        ? "missing-settings"
        : /fetch|network|http request/i.test(errorText)
          ? "upstream-fetch"
          : /subscription processing/i.test(errorText)
            ? "subscription-processing"
            : "unexpected";
      console.error("WASM_FAILURE_CATEGORY", stage, category);
      console.error("WASM execution failed:", {
        name: error?.name ?? "UnknownError",
      });

      return new Response("WASM execution failed. Check Worker logs.", {
        status: 500,
      });
    }
  },
};
