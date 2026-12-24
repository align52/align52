//! A disposable child of the native window. Only the workspace has Tauri's IPC
//! handler. The child has a blank shell containing one opaque sandboxed frame.
use serde::Deserialize;
use tauri::WebviewWindow;

#[derive(Clone, Copy, Deserialize)]
pub(crate) struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Action {
    Open {
        document: String,
        bounds: Bounds,
        #[serde(default)]
        preview: bool,
        #[serde(default = "default_true")]
        visible: bool,
    },
    Server {
        preview_id: Option<align52_proto::PreviewId>,
        address: String,
        bounds: Bounds,
        #[serde(default = "default_true")]
        visible: bool,
    },
    Move {
        bounds: Bounds,
    },
    Visible {
        visible: bool,
    },
    Reload,
    Close,
}

#[tauri::command]
pub(crate) async fn page_surface(window: WebviewWindow, run: String, action: Action) -> Result<(), String> {
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = sender.try_send(platform::apply(&owner, run, action));
        })
        .map_err(|e| e.to_string())?;
    receiver.recv().await.ok_or("The page window closed.")?
}

pub(crate) use platform::forget;
#[cfg(all(debug_assertions, feature = "review", target_os = "macos"))]
pub(crate) use platform::{fixture_action, FixtureAction};

#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    use super::*;
    pub(crate) fn apply(_: &WebviewWindow, _: String, _: Action) -> Result<(), String> {
        Err("This system cannot open a closed live page.".into())
    }
    pub(crate) fn forget(_: &str) {}
}

#[cfg(any(target_os = "macos", windows))]
mod platform {
    use super::*;
    use std::{cell::RefCell, collections::HashMap};
    use wry::{
        dpi::{LogicalPosition, LogicalSize},
        Rect, WebView, WebViewBuilder,
    };

    thread_local! {
        static OPEN: RefCell<HashMap<(String, String), WebView>> = RefCell::new(HashMap::new());
    }

    pub(crate) fn forget(owner: &str) {
        OPEN.with_borrow_mut(|views| views.retain(|(label, _), _| label != owner));
    }

    #[cfg(all(debug_assertions, feature = "review", target_os = "macos"))]
    pub(crate) enum FixtureAction {
        Click { x: f64, y: f64 },
        Snapshot(std::path::PathBuf),
    }

    #[cfg(all(debug_assertions, feature = "review", target_os = "macos"))]
    pub(crate) fn fixture_action(owner: &str, action: FixtureAction) {
        use wry::WebViewExtMacOS;
        OPEN.with_borrow(|views| {
            if let Some((_, view)) = views.iter().find(|((label, _), _)| label == owner) {
                let webview = view.webview();
                match action {
                    FixtureAction::Click { x, y } => crate::native::click_fixture_view(&webview, x, y),
                    FixtureAction::Snapshot(path) => {
                        let handle = objc2::rc::Retained::as_ptr(&webview).cast_mut().cast();
                        crate::native::snapshot(handle, path, |ok| {
                            crate::log(serde_json::json!({"event":"page-snapshot","ok":ok}))
                        });
                    }
                }
            }
        });
    }

    impl Bounds {
        fn rect(self) -> Result<Rect, String> {
            if ![self.x, self.y, self.width, self.height].iter().all(|n| n.is_finite())
                || self.width < 1.0
                || self.height < 1.0
            {
                return Err("The live pane has no visible bounds.".into());
            }
            Ok(Rect {
                position: LogicalPosition::new(self.x, self.y).into(),
                size: LogicalSize::new(self.width, self.height).into(),
            })
        }
    }

    pub(crate) fn apply(window: &WebviewWindow, run: String, action: Action) -> Result<(), String> {
        let label = window.label();
        if let Action::Server { address, bounds, visible, preview_id } = action {
            use tauri::Manager;
            let targets = &window.state::<crate::Host>().targets;
            if let Some(id) = preview_id {
                let proxy = targets.preview_surface(label, id, &address).ok_or("The environment preview closed.")?;
                let origin = tauri::Url::parse(&address).map_err(|e| e.to_string())?;
                let view =
                    server_view(window, origin.clone(), bounds.rect()?, visible, true, proxy.as_ref(), Some(&run))?;
                #[cfg(target_os = "macos")]
                {
                    use tauri::Emitter;
                    use wry::WebViewExtMacOS;
                    let rules = window
                        .state::<crate::Host>()
                        .core
                        .get()
                        .ok_or("The workspace is starting.")?
                        .data
                        .join("frames");
                    std::fs::create_dir_all(&rules).map_err(|e| e.to_string())?;
                    let rule_store = tempfile::tempdir_in(rules).map_err(|e| e.to_string())?;
                    let rule_dir = rule_store.path().to_owned();
                    let wk = view.webview();
                    let handle = objc2::rc::Retained::as_ptr(&wk).cast_mut().cast();
                    let owner = window.clone();
                    let event = format!("page-preview-{run}");
                    crate::native::confine(handle, &crate::frames::preview_rules(&origin), &rule_dir, move |ok| {
                        let _store = &rule_store;
                        if ok {
                            use objc2_foundation::{NSString, NSURLRequest, NSURL};
                            if let Some(url) = NSURL::URLWithString(&NSString::from_str(origin.as_str())) {
                                unsafe {
                                    wk.loadRequest(&NSURLRequest::requestWithURL(&url));
                                }
                            }
                        } else {
                            let _ = owner.emit(&event, serde_json::json!({"kind":"error","value":"WebKit could not isolate the environment preview."}));
                        }
                    });
                }
                #[cfg(windows)]
                view.load_url(&address).map_err(|e| e.to_string())?;
                OPEN.with_borrow_mut(|views| views.insert((label.into(), run), view));
                return Ok(());
            }
            if targets.target(label).is_some() {
                return Err("Choose a registered environment preview.".into());
            }
            let address = align52_proto::dev_address(&address).ok_or("Enter a local preview address with a port.")?;
            let origin = tauri::Url::parse(&address).map_err(|e| e.to_string())?;
            let view = server_view(window, origin, bounds.rect()?, visible, false, None, None)?;
            view.load_url(&address).map_err(|e| e.to_string())?;
            OPEN.with_borrow_mut(|views| views.insert((label.into(), run), view));
            return Ok(());
        }
        if let Action::Open { document, bounds, preview, visible } = action {
            let view = create(window, document, bounds.rect()?, preview, visible, &run)?;
            let shell = concat!(
                include_str!("../../ui/src/pages/surface.html"),
                "<style>",
                include_str!("../../ui/src/tokens.css"),
                "</style>"
            );
            view.load_html(shell).map_err(|e| e.to_string())?;
            OPEN.with_borrow_mut(|views| views.insert((label.into(), run), view));
            return Ok(());
        }
        OPEN.with_borrow_mut(|views| {
            let key = (label.to_owned(), run);
            let Some(view) = views.get(&key) else { return Ok(()) };
            match action {
                Action::Move { bounds } => view.set_bounds(bounds.rect()?).map_err(|e| e.to_string())?,
                Action::Visible { visible } => view.set_visible(visible).map_err(|e| e.to_string())?,
                Action::Reload => view.reload().map_err(|e| e.to_string())?,
                Action::Close => {
                    views.remove(&key);
                    #[cfg(all(debug_assertions, feature = "review"))]
                    if std::env::var_os("ALIGN52_PAGE_FIXTURE").is_some() {
                        crate::log(serde_json::json!({"event": "page-fixture-disposed"}));
                    }
                }
                Action::Open { .. } | Action::Server { .. } => unreachable!(),
            }
            Ok(())
        })
    }

    fn server_view(
        window: &WebviewWindow,
        origin: tauri::Url,
        rect: Rect,
        visible: bool,
        remote: bool,
        proxy: Option<&crate::targets::preview_proxy::PreviewProxy>,
        run: Option<&str>,
    ) -> Result<WebView, String> {
        #[cfg(target_os = "macos")]
        let builder = {
            use wry::{WebViewBuilderExtDarwin, WebViewBuilderExtMacos};
            WebViewBuilder::new().with_allow_link_preview(false).with_webview_configuration(if remote {
                crate::native::preview_configuration(&origin, proxy)?
            } else {
                crate::native::live_page_configuration(true)?
            })
        };
        #[cfg(windows)]
        let (mut context, profile) = {
            use tauri::Manager;
            let data = window.app_handle().path().app_local_data_dir().map_err(|e| e.to_string())?;
            let profile = if remote {
                let root = data.join("preview-profiles");
                std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
                Some(tempfile::tempdir_in(root).map_err(|e| e.to_string())?)
            } else {
                None
            };
            let folder = profile.as_ref().map_or_else(|| data.join("dev-server-view"), |p| p.path().to_owned());
            (wry::WebContext::new(Some(folder)), profile)
        };
        #[cfg(windows)]
        let builder = {
            use wry::WebViewBuilderExtWindows;
            WebViewBuilder::new_with_web_context(&mut context)
                .with_additional_browser_args(match proxy {
                    Some(proxy) => format!("--proxy-server=http://127.0.0.1:{} --proxy-bypass-list=\"<-loopback>\" --disable-quic --force-webrtc-ip-handling-policy=disable_non_proxied_udp --disable-background-networking --dns-prefetch-disable --disable-features=FileSystemAccessAPI",proxy.port),
                    None if remote => format!("--proxy-server=http://127.0.0.1:{} --proxy-bypass-list=\"<-loopback>;127.0.0.1:{}\" --disable-quic --force-webrtc-ip-handling-policy=disable_non_proxied_udp --disable-background-networking",origin.port().unwrap(),origin.port().unwrap()),
                    None => "--disable-background-networking --disable-features=FileSystemAccessAPI".into(),
                })
                .with_browser_accelerator_keys(false)
                .with_default_context_menus(false)
        };
        let view = builder
            .with_incognito(true)
            .with_devtools(false)
            .with_bounds(rect)
            .with_visible(visible)
            .with_focused(false)
            .with_clipboard(false)
            .with_permission_handler(|_| wry::PermissionResponse::Deny)
            .with_drag_drop_handler(|_| true)
            .with_download_started_handler(|_, _| false)
            .build_as_child(window)
            .map_err(|e| e.to_string())?;
        let report = run.map(|run| {
            use tauri::Emitter;
            let event = format!("page-preview-{run}");
            let owner = window.clone();
            Box::new(move || {
                let _ = owner.emit(&event, serde_json::json!({"kind":"error", "value":"The environment preview could not load its address or verify its certificate."}));
            }) as Box<dyn Fn()>
        });
        #[cfg(target_os = "macos")]
        {
            crate::native::close_live_file_panel(&view);
            let tls_name = proxy.filter(|_| origin.scheme() == "https").map(|p| p.tls_name.clone());
            crate::native::dev_navigation(&view, origin, !remote, tls_name, report);
        }
        #[cfg(windows)]
        {
            if let Some(profile) = profile {
                crate::native::remove_preview_profile_on_exit(&view, profile).map_err(|e| e.to_string())?;
            }
            crate::native::close_live_page_network(&view, Some(origin), remote, proxy, report)
                .map_err(|e| e.to_string())?;
        }
        Ok(view)
    }

    fn create(
        window: &WebviewWindow,
        document: String,
        rect: Rect,
        preview: bool,
        visible: bool,
        run: &str,
    ) -> Result<WebView, String> {
        let source = serde_json::to_string(&document).map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        let builder = {
            use wry::{WebViewBuilderExtDarwin, WebViewBuilderExtMacos};
            WebViewBuilder::new()
                .with_allow_link_preview(false)
                .with_webview_configuration(crate::native::live_page_configuration(false)?)
        };
        #[cfg(windows)]
        let mut context = {
            use tauri::Manager;
            wry::WebContext::new(Some(
                window.app_handle().path().app_local_data_dir().map_err(|e| e.to_string())?.join("offline-page-view"),
            ))
        };
        #[cfg(windows)]
        let builder = {
            use wry::WebViewBuilderExtWindows;
            WebViewBuilder::new_with_web_context(&mut context)
                .with_additional_browser_args("--disable-background-networking --dns-prefetch-disable --disable-features=Prerender2,SpeculationRulesPrefetchProxy --host-resolver-rules=\"MAP * ~NOTFOUND\" --force-webrtc-ip-handling-policy=disable_non_proxied_udp")
                .with_browser_accelerator_keys(false).with_default_context_menus(false)
        };
        // A Review fixture can observe a report from its own page. This only
        // writes a debug event. The child has no command or message handler.
        #[cfg(all(debug_assertions, feature = "review"))]
        let fixture = std::env::var_os("ALIGN52_PAGE_FIXTURE").is_some();
        #[cfg(all(debug_assertions, feature = "review"))]
        let builder = if fixture {
            builder.with_initialization_script("if(window===top)addEventListener('message',e=>{if(e.source===document.querySelector('iframe')?.contentWindow && e.data?.pageFixture) document.title='page-fixture '+JSON.stringify(e.data.pageFixture);});")
                .with_document_title_changed_handler(|title| {
                    if let Some(report) = title.strip_prefix("page-fixture ") {
                        if let Ok(value) = serde_json::from_str::<serde_json::Value>(report) {
                            crate::log(serde_json::json!({"event":"page-fixture","result":value}));
                        }
                    }
                })
        } else {
            builder
        };
        let builder = if preview {
            use tauri::Emitter;
            let owner = window.clone();
            let id = run.to_owned();
            builder
                .with_initialization_script(include_str!("../../ui/src/pages/preview-shell.js"))
                .with_document_title_changed_handler(move |title| {
                    if !title.starts_with("Page preview ") {
                        return;
                    }
                    let owner = owner.clone();
                    let id = id.clone();
                    let _ = owner.clone().run_on_main_thread(move || {
                        OPEN.with_borrow(|views| {
                            if let Some(view) = views.get(&(owner.label().into(), id.clone())) {
                                let _ = view.evaluate_script_with_callback("window.pagePreview", move |raw| {
                                    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
                                        let _ = owner.emit_to(owner.label(), &format!("page-preview-{id}"), value);
                                    }
                                });
                            }
                        })
                    });
                })
        } else {
            builder
        };
        let view = builder
            .with_initialization_script(format!("if(window===top)addEventListener('DOMContentLoaded',()=>{{const frame=document.querySelector('iframe');if(frame)frame.srcdoc={source};}},{{once:true}});"))
            .with_incognito(true)
            .with_devtools(false)
            .with_bounds(rect)
            .with_visible(visible)
            .with_focused(false)
            .with_clipboard(false)
            .with_permission_handler(|_| wry::PermissionResponse::Deny)
            .with_drag_drop_handler(|_| true)
            .with_navigation_handler(|url| matches!(url.as_str(), "about:blank" | "about:srcdoc"))
            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
            .with_download_started_handler(|_, _| false)
            .build_as_child(window)
            .map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        crate::native::close_live_file_panel(&view);
        #[cfg(windows)]
        crate::native::close_live_page_network(&view, None, false, None, None).map_err(|e| e.to_string())?;
        Ok(view)
    }
}

#[cfg(any(target_os = "macos", windows, test))]
pub(crate) fn same_origin(origin: &tauri::Url, target: &str) -> bool {
    tauri::Url::parse(target)
        .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.origin() == origin.origin())
}
#[cfg(any(target_os = "macos", windows))]
pub(crate) fn external_link(target: &str) {
    if tauri::Url::parse(target).is_ok_and(|url| matches!(url.scheme(), "http" | "https")) {
        let _ = crate::open::open(&serde_json::json!({"target":target}), &[], crate::passive_run());
    }
}
#[cfg(any(target_os = "macos", windows))]
pub(crate) fn server_navigation(origin: &tauri::Url, target: &str, follow_link: bool) -> bool {
    if same_origin(origin, target) {
        return true;
    }
    #[cfg(all(debug_assertions, feature = "review"))]
    if std::env::var_os("ALIGN52_PAGE_FIXTURE").is_some() {
        crate::log(serde_json::json!({"event":"dev-fixture-navigation-refused"}));
    }
    if follow_link {
        external_link(target);
    }
    false
}

#[cfg(test)]
mod server_tests {
    #[test]
    fn navigation_matches_the_origin_tuple() {
        let origin = tauri::Url::parse("http://localhost:5173/").unwrap();
        assert!(super::same_origin(&origin, "http://localhost:5173/app?x=3"));
        for url in [
            "https://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:5174",
            "http://localhost:5173@example.org",
            "file:///tmp/page",
            "tauri://localhost",
            "about:blank",
            "blob:http://localhost:5173/id",
        ] {
            assert!(!super::same_origin(&origin, url), "{url}");
        }
    }

    #[test]
    fn surface_actions_decode_visibility() {
        let open_default: super::Action = serde_json::from_str(
            r#"{"kind":"open","document":"<p>hi</p>","bounds":{"x":0,"y":0,"width":100,"height":100}}"#,
        )
        .unwrap();
        assert!(matches!(open_default, super::Action::Open { visible: true, .. }));

        let open_hidden: super::Action = serde_json::from_str(
            r#"{"kind":"open","document":"<p>hi</p>","bounds":{"x":0,"y":0,"width":100,"height":100},"visible":false}"#,
        )
        .unwrap();
        assert!(matches!(open_hidden, super::Action::Open { visible: false, .. }));

        let server_hidden: super::Action = serde_json::from_str(
            r#"{"kind":"server","address":"http://127.0.0.1:5173","bounds":{"x":0,"y":0,"width":100,"height":100},"visible":false}"#,
        )
        .unwrap();
        assert!(matches!(server_hidden, super::Action::Server { visible: false, .. }));

        let hide: super::Action = serde_json::from_str(r#"{"kind":"visible","visible":false}"#).unwrap();
        assert!(matches!(hide, super::Action::Visible { visible: false }));
    }
}
