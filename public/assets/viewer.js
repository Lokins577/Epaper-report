(function () {
  "use strict";

  var params = new URLSearchParams(window.location.search);
  var key = params.get("k") || "";
  var statusEl = document.getElementById("status");
  var stage = document.getElementById("stage");
  var canvas = document.getElementById("pdfCanvas");
  var pageInfo = document.getElementById("pageInfo");
  var downloadBtn = document.getElementById("downloadBtn");
  var fileUrl = "/api/report/file/" + encodeURIComponent(key);
  var embedded = /MicroMessenger|QQ\//i.test(navigator.userAgent);
  var doc = null;
  var pageNumber = 1;
  var zoom = 1;
  var renderToken = 0;

  if (key) downloadBtn.setAttribute("href", fileUrl + "?dl=1");

  function showStatus(html) {
    statusEl.innerHTML = html;
    statusEl.classList.remove("hidden");
    canvas.classList.add("hidden");
  }

  function hideStatus() {
    statusEl.classList.add("hidden");
    canvas.classList.remove("hidden");
  }

  function fallback(title, detail, canDownload) {
    // 预览失败时隐藏翻页 / 缩放 / 下载工具，只保留「返回」，避免点到无效按钮
    document.body.classList.add("viewer-fallback");
    var tip = embedded
      ? "<p class=\"small muted\" style=\"margin-top:10px\">微信内建议点「下载」保存后用 WPS 打开，或点右上角「···」选择「在浏览器打开」。</p>"
      : "";
    var buttons = [];
    if (canDownload && key) {
      buttons.push("<a class=\"btn btn-primary\" href=\"" + fileUrl + "?dl=1\">下载 PDF</a>");
    }
    buttons.push(key ? "<a class=\"btn\" href=\"/app\">返回我的报告</a>" : "<a class=\"btn btn-primary\" href=\"/app\">去登录</a>");
    showStatus(
      "<h2>" +
        title +
        "</h2><p class=\"muted small\" style=\"margin-top:8px\">" +
        detail +
        "</p>" +
        tip +
        "<div class=\"row\" style=\"justify-content:center;margin-top:16px\">" +
        buttons.join("") +
        "</div>",
    );
  }

  if (!/^[a-z0-9]{24,64}$/.test(key)) {
    fallback("链接无效", "请从「我的报告」页面重新进入。");
    return;
  }

  if (typeof window.pdfjsLib === "undefined") {
    fallback("当前浏览器无法在线预览", "预览组件未能加载，请直接下载 PDF 查看。", true);
    return;
  }

  window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.js";

  var loadingTask = window.pdfjsLib.getDocument({
    url: fileUrl,
    cMapUrl: "/vendor/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/vendor/standard_fonts/",
    withCredentials: true,
  });

  loadingTask.promise
    .then(function (loaded) {
      doc = loaded;
      var total = doc.numPages;
      pageInfo.textContent = "1 / " + total;
      return renderPage();
    })
    .catch(function (error) {
      var message = (error && error.message) || String(error);
      if (/401|Unauthorized/i.test(message)) {
        fallback("登录已过期", "请重新登录后再查看报告。");
        return;
      }
      if (/404|Missing PDF/i.test(message)) {
        fallback("报告不存在", "老师可能还未上传或已替换该报告，请回到「我的报告」刷新。");
        return;
      }
      fallback("无法预览该 PDF", "预览失败：" + message, true);
    });

  function renderPage() {
    if (!doc) return Promise.resolve();
    var token = ++renderToken;

    return doc.getPage(pageNumber).then(function (page) {
      if (token !== renderToken) return;

      var available = Math.max(280, stage.clientWidth - 24);
      var baseViewport = page.getViewport({ scale: 1 });
      var fitScale = Math.min(3, available / baseViewport.width);
      var outputScale = Math.min(window.devicePixelRatio || 1, 2);
      var viewport = page.getViewport({ scale: fitScale * zoom * outputScale });

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = Math.floor(viewport.width / outputScale) + "px";

      pageInfo.textContent = pageNumber + " / " + doc.numPages;
      document.getElementById("prevPage").disabled = pageNumber <= 1;
      document.getElementById("nextPage").disabled = pageNumber >= doc.numPages;

      return page
        .render({ canvasContext: canvas.getContext("2d"), viewport: viewport })
        .promise.then(function () {
          if (token !== renderToken) return;
          hideStatus();
        });
    });
  }

  document.getElementById("prevPage").addEventListener("click", function () {
    if (!doc || pageNumber <= 1) return;
    pageNumber -= 1;
    renderPage().catch(function () {});
    window.scrollTo({ top: 0, behavior: "auto" });
  });

  document.getElementById("nextPage").addEventListener("click", function () {
    if (!doc || pageNumber >= doc.numPages) return;
    pageNumber += 1;
    renderPage().catch(function () {});
    window.scrollTo({ top: 0, behavior: "auto" });
  });

  document.getElementById("zoomIn").addEventListener("click", function () {
    zoom = Math.min(3, zoom + 0.25);
    renderPage().catch(function () {});
  });

  document.getElementById("zoomOut").addEventListener("click", function () {
    zoom = Math.max(0.75, zoom - 0.25);
    renderPage().catch(function () {});
  });

  var resizeTimer = null;
  window.addEventListener("resize", function () {
    if (!doc) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      renderPage().catch(function () {});
    }, 200);
  });
})();
