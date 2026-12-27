(function () {
  "use strict";

  var $ = function (id) {
    return document.getElementById(id);
  };

  var views = {
    loading: $("viewLoading"),
    login: $("viewLogin"),
    report: $("viewReport"),
  };

  var state = { student: null };

  function show(name) {
    Object.keys(views).forEach(function (key) {
      views[key].classList.toggle("hidden", key !== name);
    });
    $("logoutBtn").classList.toggle("hidden", name !== "report");
  }

  function request(path, options) {
    return fetch(path, Object.assign({ credentials: "same-origin" }, options || {})).then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          return { response: response, data: data };
        });
    });
  }

  function formatSize(bytes) {
    if (!bytes && bytes !== 0) return "-";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  }

  function formatTime(iso) {
    if (!iso) return "-";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return iso;
    var pad = function (value) {
      return String(value).padStart(2, "0");
    };
    return (
      date.getFullYear() +
      "-" +
      pad(date.getMonth() + 1) +
      "-" +
      pad(date.getDate()) +
      " " +
      pad(date.getHours()) +
      ":" +
      pad(date.getMinutes())
    );
  }

  function isEmbeddedBrowser() {
    return /MicroMessenger|QQ\//i.test(navigator.userAgent);
  }

  function setAlert(el, message, variant) {
    el.className = "alert alert-" + (variant || "error");
    el.textContent = message;
    el.classList.remove("hidden");
  }

  function hide(el) {
    el.classList.add("hidden");
  }

  function renderReports(student) {
    var list = $("reportList");
    list.textContent = "";

    var fragment = document.createDocumentFragment();
    student.reports.forEach(function (report) {
      var item = document.createElement("div");
      item.className = "report-item";

      var head = document.createElement("div");
      head.className = "report-head";
      var title = document.createElement("strong");
      title.textContent = report.batchName ? report.batchName + " · " + report.module : report.module;
      head.appendChild(title);

      var meta = document.createElement("p");
      meta.className = "small muted report-meta";
      meta.textContent = formatTime(report.uploadedAt) + " 更新" + (report.size ? " · " + formatSize(report.size) : "");

      var actions = document.createElement("div");
      actions.className = "actions";
      var preview = document.createElement("a");
      preview.className = "btn btn-primary";
      preview.textContent = "在线预览";
      preview.setAttribute("href", "/viewer?k=" + encodeURIComponent(report.key));
      var download = document.createElement("a");
      download.className = "btn";
      download.textContent = "下载 PDF";
      download.setAttribute("href", "/api/report/file/" + encodeURIComponent(report.key) + "?dl=1");
      download.setAttribute(
        "download",
        [student.studentId, student.name, report.batchName, report.module].filter(Boolean).join("-") + ".pdf",
      );
      actions.appendChild(preview);
      actions.appendChild(download);

      item.appendChild(head);
      item.appendChild(meta);
      if (report.batchNote || report.batchDueAt) {
        var extra = document.createElement("p");
        extra.className = "small muted report-meta";
        extra.textContent = [report.batchNote, report.batchDueAt ? "截止 " + report.batchDueAt : ""]
          .filter(Boolean)
          .join(" · ");
        item.appendChild(extra);
      }
      item.appendChild(actions);
      fragment.appendChild(item);
    });

    list.appendChild(fragment);
  }

  function render() {
    var student = state.student;
    if (!student) return;

    $("greeting").textContent = "你好，" + student.name;
    $("subline").textContent =
      "学号 " +
      student.studentId +
      (student.className ? " · " + student.className : "") +
      " · 最近登录 " +
      formatTime(student.lastLoginAt);

    $("pwdBadge").classList.toggle("hidden", !student.mustChangePassword);
    $("pwdAlert").classList.toggle("hidden", !student.mustChangePassword);

    var reports = student.reports || [];
    if (reports.length > 0) {
      $("reportReady").classList.remove("hidden");
      hide($("reportEmpty"));
      renderReports(student);
    } else {
      hide($("reportReady"));
      $("reportEmpty").classList.remove("hidden");
    }

    $("wechatTip").classList.toggle("hidden", !isEmbeddedBrowser());
    show("report");
  }

  function loadMe() {
    return request("/api/me").then(function (result) {
      if (!result.response.ok || !result.data || !result.data.student) {
        if (result.response.status === 401) {
          show("login");
          return false;
        }
        setAlert($("loginError"), (result.data && result.data.error) || "加载失败，请刷新重试");
        show("login");
        return false;
      }
      state.student = result.data.student;
      render();
      return true;
    });
  }

  $("loginForm").addEventListener("submit", function (event) {
    event.preventDefault();
    var studentId = $("studentId").value.trim();
    var password = $("password").value;
    if (!studentId || !password) {
      setAlert($("loginError"), "请填写学号和密码");
      return;
    }
    var button = $("loginBtn");
    button.disabled = true;
    button.textContent = "登录中…";
    hide($("loginError"));

    request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ studentId: studentId, password: password }),
    })
      .then(function (result) {
        if (!result.response.ok) {
          var message = (result.data && result.data.error) || "登录失败，请稍后重试";
          setAlert($("loginError"), message);
          $("password").value = "";
          return;
        }
        $("password").value = "";
        return loadMe();
      })
      .catch(function () {
        setAlert($("loginError"), "网络异常，请检查网络后重试");
      })
      .finally(function () {
        button.disabled = false;
        button.textContent = "登录";
      });
  });

  $("pwdForm").addEventListener("submit", function (event) {
    event.preventDefault();
    var currentPassword = $("currentPassword").value;
    var newPassword = $("newPassword").value;
    var confirmPassword = $("confirmPassword").value;
    var status = $("pwdStatus");

    if (!currentPassword || !newPassword) {
      setAlert(status, "请填写当前密码和新密码");
      return;
    }
    if (newPassword !== confirmPassword) {
      setAlert(status, "两次输入的新密码不一致");
      return;
    }

    var button = $("pwdBtn");
    button.disabled = true;
    button.textContent = "保存中…";

    request("/api/auth/password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: currentPassword, newPassword: newPassword }),
    })
      .then(function (result) {
        if (!result.response.ok) {
          setAlert(status, (result.data && result.data.error) || "修改失败，请重试");
          return;
        }
        setAlert(status, "密码已修改，请记住新密码", "ok");
        $("currentPassword").value = "";
        $("newPassword").value = "";
        $("confirmPassword").value = "";
        return loadMe();
      })
      .catch(function () {
        setAlert(status, "网络异常，请稍后重试");
      })
      .finally(function () {
        button.disabled = false;
        button.textContent = "保存新密码";
      });
  });

  $("logoutBtn").addEventListener("click", function () {
    fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).finally(function () {
      window.location.reload();
    });
  });

  $("gotoPwd").addEventListener("click", function () {
    $("pwdCard").open = true;
    $("pwdCard").scrollIntoView({ behavior: "smooth", block: "start" });
    $("currentPassword").focus();
  });

  var prefill = new URLSearchParams(window.location.search).get("id");
  if (prefill) $("studentId").value = prefill;

  loadMe().catch(function () {
    show("login");
  });
})();
