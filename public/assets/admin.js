(function () {
  "use strict";

  var $ = function (id) {
    return document.getElementById(id);
  };

  var state = {
    mode: "login",
    students: [],
    batches: [],
    batchDetail: null,
    archives: [],
    archiveSeq: 0,
    importToken: 0,
    importing: false,
    abort: false,
  };

  function api(path, options) {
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

  function formatTime(iso) {
    if (!iso) return "—";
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

  function setAlert(el, message, variant) {
    el.className = "alert alert-" + (variant || "error");
    el.textContent = message;
    el.classList.remove("hidden");
  }

  function hide(el) {
    el.classList.add("hidden");
  }

  function classLabel(value) {
    return value || "未分班";
  }

  /* ---------------- 登录 / 初始化 ---------------- */

  function enterAuth(mode) {
    state.mode = mode;
    $("viewAdminLoading").classList.add("hidden");
    $("viewConsole").classList.add("hidden");
    $("viewAuth").classList.remove("hidden");
    $("adminLogout").classList.add("hidden");

    var isSetup = mode === "setup";
    $("authTitle").textContent = isSetup ? "初始化管理员密码" : "教师登录";
    $("authDesc").textContent = isSetup ? "首次使用，请先设置管理员密码" : "";
    $("authDesc").classList.toggle("hidden", !isSetup);
    $("tokenField").classList.toggle("hidden", !isSetup);
    $("confirmField").classList.toggle("hidden", !isSetup);
    $("adminPassword").setAttribute("autocomplete", isSetup ? "new-password" : "current-password");
    $("authBtn").textContent = isSetup ? "设置并登录" : "登录";
    $("authHint").textContent = isSetup
      ? "设置口令即部署时配置的 ADMIN_SETUP_TOKEN；设置后请保存好管理员密码。"
      : "";
    $("authHint").classList.toggle("hidden", !isSetup);
    $("switchToSetup").classList.toggle("hidden", isSetup);
    hide($("authError"));
  }

  function enterConsole() {
    $("viewAdminLoading").classList.add("hidden");
    $("viewAuth").classList.add("hidden");
    $("viewConsole").classList.remove("hidden");
    $("adminLogout").classList.remove("hidden");
    loadStudents();
  }

  $("authForm").addEventListener("submit", function (event) {
    event.preventDefault();
    var password = $("adminPassword").value;
    var setupToken = $("setupToken").value;
    var confirm = $("adminPassword2").value;
    var button = $("authBtn");

    if (state.mode === "setup") {
      if (!setupToken) {
        setAlert($("authError"), "请填写设置口令");
        return;
      }
      if (password.length < 8) {
        setAlert($("authError"), "管理员密码至少 8 位");
        return;
      }
      if (password !== confirm) {
        setAlert($("authError"), "两次输入的密码不一致");
        return;
      }
    } else if (!password) {
      setAlert($("authError"), "请输入密码");
      return;
    }

    button.disabled = true;
    button.textContent = "请稍候…";
    hide($("authError"));

    var path = state.mode === "setup" ? "/api/admin/setup" : "/api/admin/login";
    var body = state.mode === "setup" ? { token: setupToken, password: password } : { password: password };

    api(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
      .then(function (result) {
        if (!result.response.ok) {
          setAlert($("authError"), (result.data && result.data.error) || "操作失败，请重试");
          return;
        }
        $("adminPassword").value = "";
        $("adminPassword2").value = "";
        $("setupToken").value = "";
        enterConsole();
      })
      .catch(function () {
        setAlert($("authError"), "网络异常，请稍后重试");
      })
      .finally(function () {
        button.disabled = false;
        button.textContent = state.mode === "setup" ? "设置并登录" : "登录";
      });
  });

  $("switchToSetup").addEventListener("click", function () {
    enterAuth("setup");
  });

  $("adminLogout").addEventListener("click", function () {
    fetch("/api/admin/logout", { method: "POST", credentials: "same-origin" }).finally(function () {
      window.location.reload();
    });
  });

  /* ---------------- 台账 ---------------- */

  function refreshClassOptions() {
    var select = $("classFilter");
    var current = select.value;
    var classes = [];
    state.students.forEach(function (item) {
      var value = item.className || "";
      if (classes.indexOf(value) === -1) classes.push(value);
    });

    select.textContent = "";
    var all = document.createElement("option");
    all.value = "";
    all.textContent = "全部班级";
    select.appendChild(all);
    classes.forEach(function (value) {
      var option = document.createElement("option");
      option.value = value;
      option.textContent = classLabel(value);
      select.appendChild(option);
    });

    select.value = classes.indexOf(current) >= 0 ? current : "";
  }

  function renderStudents() {
    var keyword = $("studentSearch").value.trim().toLowerCase();
    var selectedClass = $("classFilter").value;

    var rows = state.students.filter(function (item) {
      if (selectedClass && (item.className || "") !== selectedClass) return false;
      if (!keyword) return true;
      return (
        item.studentId.toLowerCase().indexOf(keyword) >= 0 ||
        item.name.toLowerCase().indexOf(keyword) >= 0 ||
        classLabel(item.className).toLowerCase().indexOf(keyword) >= 0
      );
    });

    var tbody = $("studentRows");
    var fragment = document.createDocumentFragment();

    function appendGroupRow(label, count) {
      var tr = document.createElement("tr");
      tr.className = "group-row";
      var td = document.createElement("td");
      td.colSpan = 6;
      td.textContent = label + " · " + count + " 名学生";
      tr.appendChild(td);
      fragment.appendChild(tr);
    }

    var groups = [];
    var index = Object.create(null);
    rows.forEach(function (item) {
      var key = item.className || "";
      if (!index[key]) {
        index[key] = { key: key, items: [] };
        groups.push(index[key]);
      }
      index[key].items.push(item);
    });

    groups.forEach(function (group) {
      appendGroupRow(classLabel(group.key), group.items.length);

      group.items.forEach(function (item) {
        var tr = document.createElement("tr");

        var classCell = document.createElement("td");
        classCell.textContent = classLabel(item.className);
        tr.appendChild(classCell);

        var idCell = document.createElement("td");
        idCell.className = "num";
        idCell.textContent = item.studentId;
        tr.appendChild(idCell);

        var nameCell = document.createElement("td");
        nameCell.textContent = item.name;
        tr.appendChild(nameCell);

        var pwdCell = document.createElement("td");
        var pwdBadge = document.createElement("span");
        pwdBadge.className = "badge " + (item.mustChangePassword ? "badge-warn" : "badge-ok");
        pwdBadge.textContent = item.mustChangePassword ? "仍为初始" : "已修改";
        pwdCell.appendChild(pwdBadge);
        tr.appendChild(pwdCell);

        var loginCell = document.createElement("td");
        loginCell.textContent = formatTime(item.lastLoginAt);
        tr.appendChild(loginCell);

        var actionCell = document.createElement("td");
        var resetButton = document.createElement("button");
        resetButton.type = "button";
        resetButton.className = "btn-link";
        resetButton.textContent = "重置密码";
        resetButton.setAttribute("data-reset", item.studentId);
        actionCell.appendChild(resetButton);

        var openLink = document.createElement("a");
        openLink.className = "btn-link";
        openLink.style.marginLeft = "10px";
        openLink.textContent = "学生视角";
        openLink.href = "/app?id=" + encodeURIComponent(item.studentId);
        openLink.target = "_blank";
        openLink.rel = "noopener";
        actionCell.appendChild(openLink);

        tr.appendChild(actionCell);
        fragment.appendChild(tr);
      });
    });

    tbody.textContent = "";
    tbody.appendChild(fragment);

    $("tableHint").textContent =
      keyword || selectedClass
        ? "筛选到 " + rows.length + " 名学生"
        : "共 " + groups.length + " 个班 · " + state.students.length + " 名学生";

    $("exportCsv").textContent = selectedClass ? "导出名册 · " + classLabel(selectedClass) : "导出名册";
  }

  function loadStudents() {
    return api("/api/admin/students").then(function (result) {
      if (result.response.status === 401 || result.response.status === 403) {
        enterAuth("login");
        return;
      }
      if (!result.response.ok || !result.data) {
        $("tableHint").textContent = "加载失败，请刷新页面重试";
        return;
      }
      state.students = result.data.students || [];
      var stats = result.data.stats || { total: 0, loggedIn: 0, notLoggedIn: 0, passwordChanged: 0 };
      $("statTotal").textContent = stats.total;
      $("statLogged").textContent = stats.loggedIn;
      $("statIdle").textContent = stats.notLoggedIn;
      $("statChanged").textContent = stats.passwordChanged;
      refreshClassOptions();
      renderStudents();
    });
  }

  $("studentSearch").addEventListener("input", renderStudents);
  $("classFilter").addEventListener("change", renderStudents);

  $("studentRows").addEventListener("click", function (event) {
    var button = event.target.closest("[data-reset]");
    if (!button) return;
    var studentId = button.getAttribute("data-reset");
    if (!window.confirm("确认把学号 " + studentId + " 的密码重置为学号？该学生的登录状态会立即失效。")) return;

    button.disabled = true;
    api("/api/admin/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ studentId: studentId }),
    })
      .then(function (result) {
        if (!result.response.ok) {
          window.alert((result.data && result.data.error) || "重置失败");
          return;
        }
        loadStudents();
      })
      .catch(function () {
        window.alert("网络异常，请稍后重试");
      })
      .finally(function () {
        button.disabled = false;
      });
  });

  $("refreshStudents").addEventListener("click", function () {
    loadStudents();
  });

  $("exportCsv").addEventListener("click", function () {
    var params = new URLSearchParams();
    var className = $("classFilter").value;
    if (className) params.set("class", className);
    var query = params.toString();
    window.location.href = "/api/admin/export.csv" + (query ? "?" + query : "");
  });

  /* ---------------- 报告批次 ---------------- */

  function percent(part, total) {
    return total > 0 ? Math.round((part / total) * 100) : 0;
  }

  function badgeList(values, className) {
    var wrap = document.createElement("span");
    wrap.className = "badge-row";
    if (!values.length) {
      var empty = document.createElement("span");
      empty.className = "small muted";
      empty.textContent = "—";
      wrap.appendChild(empty);
      return wrap;
    }
    values.forEach(function (value) {
      var badge = document.createElement("span");
      badge.className = "badge " + (className || "");
      badge.textContent = value;
      wrap.appendChild(badge);
    });
    return wrap;
  }

  function switchTab(target) {
    document.querySelectorAll(".tab").forEach(function (item) {
      item.classList.toggle("active", item.getAttribute("data-tab") === target);
    });
    $("tabImport").classList.toggle("hidden", target !== "import");
    $("tabBatches").classList.toggle("hidden", target !== "batches");
    $("tabStudents").classList.toggle("hidden", target !== "students");
    $("statsStudents").classList.toggle("hidden", target === "batches");
    $("statsBatches").classList.toggle("hidden", target !== "batches");
    if (target === "students") loadStudents();
    if (target === "batches") loadBatches();
  }

  function loadBatches() {
    return api("/api/admin/batches").then(function (result) {
      if (result.response.status === 401 || result.response.status === 403) {
        enterAuth("login");
        return;
      }
      if (!result.response.ok || !result.data) {
        $("batchHint").textContent = "加载失败，请刷新页面重试";
        return;
      }
      state.batches = result.data.batches || [];
      renderBatchList();
    });
  }

  function renderBatchList() {
    var keyword = $("batchSearch").value.trim().toLowerCase();
    var rows = state.batches.filter(function (item) {
      return !keyword || item.name.toLowerCase().indexOf(keyword) >= 0;
    });

    var tbody = $("batchRows");
    var fragment = document.createDocumentFragment();

    rows.forEach(function (item) {
      var tr = document.createElement("tr");

      var nameCell = document.createElement("td");
      var link = document.createElement("button");
      link.type = "button";
      link.className = "btn-link";
      link.textContent = item.name;
      link.setAttribute("data-batch-open", item.name);
      nameCell.appendChild(link);
      if (!item.visible) {
        var hiddenBadge = document.createElement("span");
        hiddenBadge.className = "badge badge-warn";
        hiddenBadge.style.marginLeft = "6px";
        hiddenBadge.textContent = "已隐藏";
        nameCell.appendChild(hiddenBadge);
      }
      tr.appendChild(nameCell);

      var classCell = document.createElement("td");
      classCell.appendChild(badgeList(item.classes.map(classLabel)));
      tr.appendChild(classCell);

      var moduleCell = document.createElement("td");
      moduleCell.appendChild(badgeList(item.modules, "badge-ok"));
      tr.appendChild(moduleCell);

      var progressCell = document.createElement("td");
      progressCell.textContent = item.reportCount + " / " + item.expected;
      if (item.missingCount > 0) {
        var miss = document.createElement("span");
        miss.className = "badge badge-miss";
        miss.style.marginLeft = "6px";
        miss.textContent = "缺 " + item.missingCount;
        progressCell.appendChild(miss);
      }
      tr.appendChild(progressCell);

      var viewCell = document.createElement("td");
      viewCell.textContent = item.viewedCount + " 份 · " + percent(item.viewedCount, item.reportCount) + "%";
      tr.appendChild(viewCell);

      var timeCell = document.createElement("td");
      timeCell.textContent = formatTime(item.lastUploadAt);
      tr.appendChild(timeCell);

      var actionCell = document.createElement("td");
      var openButton = document.createElement("button");
      openButton.type = "button";
      openButton.className = "btn btn-sm";
      openButton.textContent = "查看详情";
      openButton.setAttribute("data-batch-open", item.name);
      actionCell.appendChild(openButton);
      tr.appendChild(actionCell);

      fragment.appendChild(tr);
    });

    tbody.textContent = "";
    tbody.appendChild(fragment);

    var totalReports = state.batches.reduce(function (sum, item) {
      return sum + item.reportCount;
    }, 0);
    var viewed = state.batches.reduce(function (sum, item) {
      return sum + item.viewedCount;
    }, 0);
    var classSet = Object.create(null);
    state.batches.forEach(function (item) {
      item.classes.forEach(function (name) {
        classSet[classLabel(name)] = true;
      });
    });

    $("statBatchCount").textContent = state.batches.length;
    $("statBatchReports").textContent = totalReports;
    $("statBatchClasses").textContent = Object.keys(classSet).length;
    $("statBatchViews").textContent = percent(viewed, totalReports) + "%";

    $("batchHint").textContent = rows.length
      ? "共 " + rows.length + " 个批次"
      : "还没有批次，先去「上传报告」导入一个压缩包";
  }

  function openBatch(name) {
    $("batchListView").classList.add("hidden");
    $("batchDetailView").classList.remove("hidden");
    $("batchTitle").textContent = name;
    $("batchMeta").textContent = "加载中…";

    api("/api/admin/batches/" + encodeURIComponent(name)).then(function (result) {
      if (!result.response.ok || !result.data) {
        $("batchMeta").textContent = (result.data && result.data.error) || "加载失败，请返回重试";
        return;
      }
      state.batchDetail = result.data;
      renderBatchDetail();
    });
  }

  function backToBatches() {
    state.batchDetail = null;
    $("batchDetailView").classList.add("hidden");
    $("batchListView").classList.remove("hidden");
    loadBatches();
  }

  function renderBatchDetail() {
    var data = state.batchDetail;
    if (!data) return;
    var batch = data.batch;
    var summary = data.summary;

    $("batchTitle").textContent = batch.name;
    $("batchMeta").textContent =
      (data.classes.length ? data.classes.map(classLabel).join("、") : "未分班") +
      " · " +
      data.modules.join("、") +
      " · 上传于 " +
      formatTime(batch.updatedAt);

    $("batchVisibleBadge").className = "badge " + (batch.visible ? "badge-ok" : "badge-warn");
    $("batchVisibleBadge").textContent = batch.visible ? "学生可见" : "已隐藏";

    $("batchStatExpected").textContent = summary.expected;
    $("batchStatReported").textContent = summary.reportCount;
    $("batchStatMissing").textContent = summary.missingCount;
    $("batchStatViewed").textContent = summary.viewedCount + " / " + summary.reportCount;

    $("batchNote").value = batch.note || "";
    $("batchDue").value = batch.dueAt || "";
    $("batchVisible").checked = batch.visible;
    $("batchSettingStatus").textContent = "";

    var classFilter = $("batchClassFilter");
    var currentClass = classFilter.value;
    classFilter.textContent = "";
    var allOption = document.createElement("option");
    allOption.value = "";
    allOption.textContent = "全部班级";
    classFilter.appendChild(allOption);
    data.classes.forEach(function (value) {
      var option = document.createElement("option");
      option.value = value;
      option.textContent = classLabel(value);
      classFilter.appendChild(option);
    });
    classFilter.value = currentClass;

    renderBatchMissing();
    renderBatchStudents();
  }

  function renderBatchMissing() {
    var data = state.batchDetail;
    var box = $("batchMissing");
    box.textContent = "";

    var groups = [];
    var index = Object.create(null);
    data.students.forEach(function (item) {
      if (!item.missing.length) return;
      var key = item.className || "";
      if (!index[key]) {
        index[key] = { label: classLabel(key), items: [] };
        groups.push(index[key]);
      }
      index[key].items.push(item);
    });

    if (!groups.length) {
      var ok = document.createElement("p");
      ok.className = "small muted";
      ok.textContent = "所有学生都已交齐。";
      box.appendChild(ok);
      return;
    }

    groups.forEach(function (group) {
      var line = document.createElement("div");
      var head = document.createElement("strong");
      head.className = "small";
      head.textContent = group.label + " · " + group.items.length + " 人未交齐";
      line.appendChild(head);

      var badges = document.createElement("span");
      badges.className = "badge-row";
      badges.style.marginTop = "6px";
      group.items.forEach(function (item) {
        var badge = document.createElement("span");
        badge.className = "badge badge-miss";
        badge.textContent = item.name + " " + item.studentId + " 缺 " + item.missing.join("、");
        badges.appendChild(badge);
      });
      line.appendChild(badges);
      box.appendChild(line);
    });
  }

  function renderBatchStudents() {
    var data = state.batchDetail;
    if (!data) return;

    var keyword = $("batchStudentSearch").value.trim().toLowerCase();
    var selectedClass = $("batchClassFilter").value;
    var onlyUnfinished = $("batchOnlyUnfinished").checked;

    var rows = data.students.filter(function (item) {
      if (selectedClass && (item.className || "") !== selectedClass) return false;
      if (onlyUnfinished) {
        var allViewed =
          item.reports.length > 0 &&
          item.reports.every(function (report) {
            return report.viewCount > 0;
          });
        if (item.missing.length === 0 && allViewed) return false;
      }
      if (!keyword) return true;
      return (
        item.studentId.toLowerCase().indexOf(keyword) >= 0 || item.name.toLowerCase().indexOf(keyword) >= 0
      );
    });

    var tbody = $("batchStudentRows");
    var fragment = document.createDocumentFragment();

    rows.forEach(function (item) {
      var tr = document.createElement("tr");

      var classCell = document.createElement("td");
      classCell.textContent = classLabel(item.className);
      tr.appendChild(classCell);

      var idCell = document.createElement("td");
      idCell.className = "num";
      idCell.textContent = item.studentId;
      tr.appendChild(idCell);

      var nameCell = document.createElement("td");
      nameCell.textContent = item.name;
      tr.appendChild(nameCell);

      var moduleCell = document.createElement("td");
      var badges = document.createElement("span");
      badges.className = "badge-row";
      data.modules.forEach(function (module) {
        var report = null;
        item.reports.forEach(function (candidate) {
          if (candidate.module === module) report = candidate;
        });
        var badge = document.createElement("span");
        badge.className = "badge " + (report ? "badge-ok" : "badge-miss");
        badge.textContent = report ? module : module + " 缺";
        if (report) badge.title = "查看 " + report.viewCount + " 次 · " + formatTime(report.lastViewedAt);
        badges.appendChild(badge);
      });
      moduleCell.appendChild(badges);
      tr.appendChild(moduleCell);

      var viewCell = document.createElement("td");
      var viewed = item.reports.filter(function (report) {
        return report.viewCount > 0;
      });
      if (viewed.length) {
        viewCell.textContent =
          "已看 " + viewed.length + " 份 · " + formatTime(viewed[viewed.length - 1].lastViewedAt);
      } else if (item.reports.length) {
        var never = document.createElement("span");
        never.className = "badge badge-warn";
        never.textContent = "未查看";
        viewCell.appendChild(never);
      } else {
        viewCell.textContent = "—";
      }
      tr.appendChild(viewCell);

      var actionCell = document.createElement("td");
      if (item.reports.length) {
        var preview = document.createElement("a");
        preview.className = "btn-link";
        preview.textContent = "预览";
        preview.href = "/viewer?k=" + encodeURIComponent(item.reports[0].key);
        preview.target = "_blank";
        preview.rel = "noopener";
        actionCell.appendChild(preview);
      } else {
        actionCell.textContent = "—";
      }
      tr.appendChild(actionCell);

      fragment.appendChild(tr);
    });

    tbody.textContent = "";
    tbody.appendChild(fragment);
    $("batchStudentHint").textContent = "显示 " + rows.length + " / " + data.students.length + " 人";
  }

  $("batchSearch").addEventListener("input", renderBatchList);
  $("refreshBatches").addEventListener("click", function () {
    loadBatches();
  });
  $("batchBack").addEventListener("click", backToBatches);
  $("batchStudentSearch").addEventListener("input", renderBatchStudents);
  $("batchClassFilter").addEventListener("change", renderBatchStudents);
  $("batchOnlyUnfinished").addEventListener("change", renderBatchStudents);

  $("batchRows").addEventListener("click", function (event) {
    var trigger = event.target.closest("[data-batch-open]");
    if (!trigger) return;
    openBatch(trigger.getAttribute("data-batch-open"));
  });

  $("batchExport").addEventListener("click", function () {
    var data = state.batchDetail;
    if (!data) return;
    window.location.href = "/api/admin/export.csv?batch=" + encodeURIComponent(data.batch.name);
  });

  $("batchSave").addEventListener("click", function () {
    var data = state.batchDetail;
    if (!data) return;
    var button = $("batchSave");
    button.disabled = true;
    api("/api/admin/batches/" + encodeURIComponent(data.batch.name), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        note: $("batchNote").value,
        dueAt: $("batchDue").value,
        visible: $("batchVisible").checked,
      }),
    })
      .then(function (result) {
        if (!result.response.ok) {
          $("batchSettingStatus").textContent = (result.data && result.data.error) || "保存失败";
          return;
        }
        $("batchSettingStatus").textContent = "已保存";
        openBatch(data.batch.name);
      })
      .catch(function () {
        $("batchSettingStatus").textContent = "网络异常，请重试";
      })
      .finally(function () {
        button.disabled = false;
      });
  });

  $("batchRename").addEventListener("click", function () {
    var data = state.batchDetail;
    if (!data) return;
    var next = window.prompt("新的批次名称", data.batch.name);
    if (next === null) return;
    next = next.trim();
    if (!next || next === data.batch.name) return;

    api("/api/admin/batches/" + encodeURIComponent(data.batch.name) + "/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: next }),
    })
      .then(function (result) {
        if (!result.response.ok) {
          window.alert((result.data && result.data.error) || "重命名失败");
          return;
        }
        openBatch(next);
      })
      .catch(function () {
        window.alert("网络异常，请稍后重试");
      });
  });

  $("batchDelete").addEventListener("click", function () {
    var data = state.batchDetail;
    if (!data) return;
    var name = data.batch.name;
    if (
      !window.confirm(
        "删除批次「" + name + "」会同时删除该批次的 " + data.summary.reportCount + " 份报告，且无法恢复。是否继续？",
      )
    ) {
      return;
    }
    var typed = window.prompt("请输入批次名称确认删除：" + name);
    if (typed === null) return;
    if (typed.trim() !== name) {
      window.alert("批次名称不一致，已取消");
      return;
    }

    api("/api/admin/batches/" + encodeURIComponent(name) + "/delete", { method: "POST" })
      .then(function (result) {
        if (!result.response.ok) {
          window.alert((result.data && result.data.error) || "删除失败");
          return;
        }
        backToBatches();
      })
      .catch(function () {
        window.alert("网络异常，请稍后重试");
      });
  });

  document.querySelectorAll(".tab").forEach(function (button) {
    button.addEventListener("click", function () {
      switchTab(button.getAttribute("data-tab"));
    });
  });

  /* ---------------- 压缩包导入（zip / rar / 7z，一次可多包） ---------------- */

  var zipInput = $("zipInput");
  var batchInput = $("batchName");
  var startButton = $("startImport");
  var summary = $("zipSummary");
  var archiveList = $("archiveList");
  var progressWrap = $("progressWrap");
  var progressBar = $("progressBar");
  var progressText = $("progressText");
  var resultBox = $("importResult");
  var failList = $("failList");

  function resetImportView() {
    hide(summary);
    hide(progressWrap);
    hide(resultBox);
    hide(failList);
    progressBar.style.width = "0%";
    progressText.textContent = "";
    resultBox.textContent = "";
    failList.textContent = "";
    failList.classList.add("hidden");
  }

  /** 默认批次名按当天日期生成，教师可改成「12.26作文练习」这类自定义名称。 */
  function defaultBatchName() {
    var now = new Date();
    return now.getMonth() + 1 + "." + now.getDate() + "作文练习";
  }

  batchInput.value = defaultBatchName();

  function closeArchive(archive) {
    if (!archive || !archive.reader) return;
    try {
      archive.reader.close();
    } catch (error) {
      /* 已经关闭 */
    }
    archive.reader = null;
  }

  function closeAllArchives() {
    state.archives.forEach(closeArchive);
  }

  function archiveStatusText(archive) {
    if (archive.status === "reading") return "正在解压…（大文件需要几秒）";
    if (archive.status === "error") return "读取失败：" + (archive.message || "文件可能已损坏或已加密");
    if (archive.status === "importing") {
      return (
        "导入中 " + archive.processed + " / " + archive.total + " · 成功 " + archive.okCount + " · 失败 " + archive.failCount
      );
    }
    if (archive.status === "aborted") return "已中断：成功 " + archive.okCount + " · 失败 " + archive.failCount;
    if (archive.status === "done") return "导入完成：成功 " + archive.okCount + " 份";
    if (archive.status === "warn") return "导入完成：成功 " + archive.okCount + " · 失败 " + archive.failCount;
    if (archive.status === "empty") return archive.message || "没有找到 PDF 文件";
    var parts = ["找到 " + archive.items.length + " 个 PDF"];
    if (archive.skipped.nonPdf.length > 0) parts.push("跳过 " + archive.skipped.nonPdf.length + " 个非 PDF");
    if (archive.skipped.junk > 0) parts.push("忽略 " + archive.skipped.junk + " 个系统垃圾文件");
    return parts.join(" · ");
  }

  function refreshArchiveStatus(archive) {
    if (archive.statusEl) {
      archive.statusEl.textContent = archiveStatusText(archive);
      archive.statusEl.style.color =
        archive.status === "error" || archive.status === "warn" ? "var(--danger)" : "";
    }
    if (archive.classInput) {
      archive.classInput.disabled = state.importing || archive.items.length === 0;
    }
  }

  /** 每个压缩包一行：包名 + 读取状态 + 可修改的班级。 */
  function buildArchiveList() {
    archiveList.textContent = "";
    if (state.archives.length === 0) {
      archiveList.classList.add("hidden");
      return;
    }
    archiveList.classList.remove("hidden");

    var fragment = document.createDocumentFragment();
    state.archives.forEach(function (archive) {
      var row = document.createElement("div");
      row.className = "log-item";
      row.style.alignItems = "center";

      var main = document.createElement("div");
      main.className = "name";
      var title = document.createElement("div");
      title.style.fontWeight = "600";
      title.style.wordBreak = "break-all";
      title.textContent = archive.fileName;
      var status = document.createElement("div");
      status.className = "small muted";
      status.textContent = archiveStatusText(archive);
      main.appendChild(title);
      main.appendChild(status);
      row.appendChild(main);

      var classField = document.createElement("input");
      classField.className = "input";
      classField.style.maxWidth = "132px";
      classField.style.minHeight = "38px";
      classField.placeholder = "班级";
      classField.value = archive.className;
      classField.disabled = state.importing || archive.items.length === 0;
      classField.addEventListener("input", function () {
        archive.className = classField.value;
      });
      row.appendChild(classField);

      archive.classInput = classField;
      archive.statusEl = status;
      fragment.appendChild(row);
    });

    archiveList.appendChild(fragment);
  }

  function updateReadyState() {
    var reading = state.archives.some(function (archive) {
      return archive.status === "reading";
    });
    var readyCount = state.archives.filter(function (archive) {
      return archive.items.length > 0;
    }).length;
    startButton.disabled = state.importing || reading || readyCount === 0;
  }

  function summarizeArchives() {
    var ready = state.archives.filter(function (archive) {
      return archive.items.length > 0;
    });
    if (ready.length === 0) {
      setAlert(summary, "选中的压缩包里没有找到可导入的 PDF 文件", "warn");
      return;
    }

    var totalPdf = ready.reduce(function (sum, archive) {
      return sum + archive.items.length;
    }, 0);
    var nonPdf = state.archives.reduce(function (sum, archive) {
      return sum + archive.skipped.nonPdf.length;
    }, 0);
    var junk = state.archives.reduce(function (sum, archive) {
      return sum + archive.skipped.junk;
    }, 0);
    var broken = state.archives.filter(function (archive) {
      return archive.status === "error";
    }).length;

    var message = "已读取 " + ready.length + " 个压缩包，共 " + totalPdf + " 个 PDF";
    if (nonPdf > 0) message += "，跳过 " + nonPdf + " 个非 PDF 文件";
    if (junk > 0) message += "，忽略 " + junk + " 个系统垃圾文件";
    if (broken > 0) message += "，" + broken + " 个压缩包读取失败";
    message += "。请核对每个压缩包对应的班级，然后点击「开始导入」。";
    setAlert(summary, message, broken > 0 ? "warn" : "info");
  }

  function isJunkPath(path, base) {
    if (path.indexOf("__MACOSX/") >= 0 || path.indexOf("__MACOSX\\") >= 0) return true;
    if (/(^|\/)\._/.test(path)) return true;
    if (base.charAt(0) === ".") return true;
    if (/\.(DS_Store|db|txt|ini|json)$/i.test(base)) return true;
    if (/^Thumbs\.db$/i.test(base)) return true;
    return false;
  }

  var CLASS_PATTERN = /((?:高[一二三]|初[一二三])?\s*[0-9一二三四五六七八九十百零〇]{1,3}\s*班)/;

  function guessClassName(fileName) {
    var base = fileName.replace(/\.(zip|rar|7z)$/i, "").normalize("NFKC");
    var match = base.match(CLASS_PATTERN);
    return match ? match[1].replace(/\s+/g, "") : "";
  }

  function collectEntries(entries, skipped) {
    var items = [];
    entries.forEach(function (entry) {
      var path = entry.path.replace(/\\/g, "/");
      var base = (path.split("/").pop() || path).normalize("NFC");
      if (isJunkPath(path, base)) {
        skipped.junk += 1;
        return;
      }
      if (!/\.pdf$/i.test(base)) {
        skipped.nonPdf.push(base);
        return;
      }
      items.push({ path: path, name: base, getBlob: entry.getBlob });
    });
    return items;
  }

  function readZip(file) {
    if (typeof window.JSZip === "undefined") {
      return Promise.reject(new Error("解压组件加载失败，请刷新页面重试"));
    }
    return window.JSZip.loadAsync(file).then(function (zip) {
      var entries = [];
      zip.forEach(function (path, entry) {
        if (entry.dir) return;
        entries.push({
          path: path,
          getBlob: function () {
            return entry.async("blob");
          },
        });
      });
      return { entries: entries, close: function () {} };
    });
  }

  function readWithLibarchive(file) {
    return import("/vendor/libarchive/libarchive.js")
      .catch(function () {
        throw new Error(
          "rar/7z 解压组件加载失败。若浏览器较旧，请把压缩包另存为 .zip 后再上传（Windows 可用 7-Zip 右键「添加到压缩文件」选 zip）",
        );
      })
      .then(function (mod) {
        mod.Archive.init({ workerUrl: "/vendor/libarchive/worker-bundle.js" });
        return mod.Archive.open(file).then(function (archive) {
          // libarchive.js 的 extractSingleFile 每次都会重新打开归档句柄且不释放，
          // 连续解压几十个文件后 wasm 堆会损坏（Memory read error / Aborted）。
          // 因此这里一次性顺序解压，再逐个上传。
          return archive.extractFiles().then(function () {
            return archive.getFilesArray().then(function (files) {
              var entries = files.map(function (item) {
                var dir = item.path || "";
                return {
                  path: dir + item.file.name,
                  getBlob: function () {
                    return item.file;
                  },
                };
              });
              return {
                entries: entries,
                close: function () {
                  archive.close();
                },
              };
            });
          });
        });
      });
  }

  function readArchive(file) {
    var ext = (file.name.match(/\.(zip|rar|7z)$/i) || [])[1];
    if (!ext) return Promise.reject(new Error("请选择 .zip / .rar / .7z 压缩包"));
    var task = ext.toLowerCase() === "zip" ? readZip(file) : readWithLibarchive(file);
    return task.then(function (reader) {
      var skipped = { junk: 0, nonPdf: [] };
      var items = collectEntries(reader.entries, skipped);
      return { reader: reader, items: items, skipped: skipped };
    });
  }

  zipInput.addEventListener("change", function () {
    if (state.importing) return;

    closeAllArchives();
    state.archives = [];
    resetImportView();
    startButton.disabled = true;

    var files = Array.prototype.slice.call(zipInput.files || []);
    if (files.length === 0) {
      buildArchiveList();
      return;
    }

    var readToken = state.importToken + 1;
    state.importToken = readToken;

    state.archives = files.map(function (file) {
      return {
        file: file,
        fileName: file.name,
        className: guessClassName(file.name),
        status: "reading",
        message: "",
        items: [],
        total: 0,
        processed: 0,
        okCount: 0,
        failCount: 0,
        skipped: { junk: 0, nonPdf: [] },
        reader: null,
        classInput: null,
        statusEl: null,
      };
    });
    buildArchiveList();
    setAlert(summary, "正在解压 " + files.length + " 个压缩包…（大文件需要几秒）", "info");

    // 逐个解压，避免多个大归档同时占用内存 / wasm 堆。
    function readAt(index) {
      if (readToken !== state.importToken) return Promise.resolve();
      if (index >= state.archives.length) return Promise.resolve();
      var archive = state.archives[index];

      return readArchive(archive.file)
        .then(function (result) {
          if (readToken !== state.importToken) {
            try {
              result.reader.close();
            } catch (error) {
              /* 已关闭 */
            }
            return;
          }
          archive.reader = result.reader;
          archive.items = result.items;
          archive.total = result.items.length;
          archive.skipped = result.skipped;
          if (result.items.length === 0) {
            archive.status = "empty";
            archive.message =
              "没有找到 PDF 文件（已忽略 " +
              result.skipped.junk +
              " 个系统垃圾文件、" +
              result.skipped.nonPdf.length +
              " 个非 PDF 文件）";
          } else {
            archive.status = "ready";
          }
          refreshArchiveStatus(archive);
          updateReadyState();
        })
        .catch(function (error) {
          if (readToken !== state.importToken) return;
          archive.status = "error";
          archive.message = (error && error.message) || "文件可能已损坏或已加密";
          refreshArchiveStatus(archive);
          updateReadyState();
        })
        .then(function () {
          return readAt(index + 1);
        });
    }

    readAt(0).then(function () {
      if (readToken !== state.importToken) return;
      updateReadyState();
      summarizeArchives();
    });
  });

  function pushFailure(bucket, fileName, reason) {
    var item = document.createElement("div");
    item.className = "log-item";
    item.style.flexDirection = "column";
    item.style.alignItems = "flex-start";
    item.style.gap = "2px";

    var nameEl = document.createElement("span");
    nameEl.className = "name";
    nameEl.textContent = fileName;
    var reasonEl = document.createElement("span");
    reasonEl.className = "small";
    reasonEl.style.color = "var(--danger)";
    reasonEl.textContent = reason;

    item.appendChild(nameEl);
    item.appendChild(reasonEl);
    bucket.appendChild(item);
  }

  function renderFailures(failures, skipped) {
    var parseFailures = failures.filter(function (item) {
      return item.kind === "parse";
    });
    var otherFailures = failures.filter(function (item) {
      return item.kind !== "parse";
    });

    failList.textContent = "";
    var container = document.createElement("div");

    function section(title, items, reasonOf) {
      if (!items.length) return;
      var head = document.createElement("div");
      head.className = "log-item";
      head.style.background = "#f9fafb";
      head.style.fontWeight = "600";
      head.textContent = title + "（" + items.length + "）";
      container.appendChild(head);
      var body = document.createElement("div");
      items.forEach(function (item) {
        pushFailure(body, item.fileName, reasonOf(item));
      });
      container.appendChild(body);
    }

    section("无法识别，未导入（请改名后重新上传）", parseFailures, function (item) {
      return item.reason;
    });
    section("上传失败", otherFailures, function (item) {
      return item.reason;
    });
    section(
      "非 PDF 文件，已跳过（未导入）",
      (skipped || []).map(function (name) {
        return { fileName: name };
      }),
      function () {
        return "不是 PDF 报告（如成绩表、课件），无需导入";
      },
    );

    failList.appendChild(container);
    failList.classList.remove("hidden");
  }

  startButton.addEventListener("click", function () {
    if (state.importing) return;

    var batchName = batchInput.value.trim();
    if (!batchName) {
      setAlert(summary, "请填写作文批次名称（如 12.26作文练习）", "error");
      batchInput.focus();
      return;
    }
    if (batchName.length > 80) {
      setAlert(summary, "批次名称最多 80 个字符", "error");
      batchInput.focus();
      return;
    }

    var archives = state.archives.filter(function (archive) {
      return archive.items.length > 0;
    });
    if (archives.length === 0) {
      setAlert(summary, "请先选择压缩包", "error");
      return;
    }
    for (var i = 0; i < archives.length; i += 1) {
      archives[i].className = (archives[i].className || "").trim();
      if (!archives[i].className) {
        setAlert(summary, "请为「" + archives[i].fileName + "」填写班级（如 7班）", "error");
        if (archives[i].classInput) archives[i].classInput.focus();
        return;
      }
    }

    state.importing = true;
    state.abort = false;
    startButton.disabled = true;
    zipInput.disabled = true;
    batchInput.disabled = true;
    archives.forEach(function (archive) {
      if (archive.classInput) archive.classInput.disabled = true;
    });
    hide($("importResult"));
    hide($("failList"));

    var total = archives.reduce(function (sum, archive) {
      return sum + archive.items.length;
    }, 0);
    var done = 0;
    var ok = 0;
    var created = 0;
    var replaced = 0;
    var failures = [];
    var moduleCounts = {};
    var multi = archives.length > 1;
    var skipped = [];
    archives.forEach(function (archive) {
      archive.skipped.nonPdf.forEach(function (name) {
        skipped.push(multi ? archive.fileName + "：" + name : name);
      });
    });

    progressWrap.classList.remove("hidden");
    progressText.textContent = "已处理 0 / " + total + " · 成功 0 · 失败 0";

    function updateProgress() {
      var percent = total === 0 ? 100 : Math.round((done / total) * 100);
      progressBar.style.width = percent + "%";
      progressText.textContent =
        "已处理 " + done + " / " + total + " · 成功 " + ok + " · 失败 " + failures.length;
    }

    async function uploadOne(item, archive) {
      var blob = await item.getBlob();
      var encodedName;
      var encodedPath;
      var encodedBatch;
      try {
        encodedName = encodeURIComponent(item.name);
        encodedPath = encodeURIComponent(item.path);
        encodedBatch = encodeURIComponent(batchName);
      } catch (error) {
        encodedName = encodeURIComponent("report.pdf");
        encodedPath = encodedName;
        encodedBatch = encodeURIComponent(batchName);
      }

      var response = await fetch("/api/admin/import", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/pdf",
          "x-file-name": encodedName,
          "x-file-path": encodedPath,
          "x-class-name": encodeURIComponent(archive.className),
          "x-batch-name": encodedBatch,
        },
        body: blob,
      });

      var data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }

      if (response.status === 401 || response.status === 403) {
        var fatal = new Error((data && data.error) || "登录已过期，请重新登录");
        fatal.fatal = true;
        throw fatal;
      }

      if (response.ok && data && data.ok === true) {
        ok += 1;
        archive.okCount += 1;
        if (data.created) created += 1;
        if (data.replaced) replaced += 1;
        var key = data.studentId + "\u0000" + (data.batchName || batchName) + "\u0000" + data.module;
        if (!moduleCounts[key]) moduleCounts[key] = { studentId: data.studentId, module: data.module, count: 0 };
        moduleCounts[key].count += 1;
        return;
      }

      var reason = (data && (data.reason || data.error)) || "HTTP " + response.status;
      var kind = data && data.reason ? "parse" : "error";
      archive.failCount += 1;
      failures.push({ fileName: item.path || item.name, reason: reason, kind: kind });
    }

    // 逐个压缩包导入：先解压好的包先上传，完成后立即释放，避免同时占用大量内存。
    async function runArchive(archive) {
      archive.status = "importing";
      archive.processed = 0;
      archive.okCount = 0;
      archive.failCount = 0;
      refreshArchiveStatus(archive);

      var queue = archive.items.slice();
      var cursor = 0;

      async function worker() {
        while (!state.abort && cursor < queue.length) {
          var item = queue[cursor];
          cursor += 1;
          try {
            await uploadOne(item, archive);
          } catch (error) {
            archive.failCount += 1;
            if (error && error.fatal) {
              state.abort = true;
              failures.push({ fileName: item.path || item.name, reason: error.message, kind: "error" });
              break;
            }
            failures.push({
              fileName: item.path || item.name,
              reason: "网络或服务器错误：" + ((error && error.message) || "未知错误"),
              kind: "error",
            });
          } finally {
            done += 1;
            archive.processed += 1;
            updateProgress();
            refreshArchiveStatus(archive);
          }
        }
      }

      await Promise.all([worker(), worker(), worker()]);

      closeArchive(archive);
      archive.items = [];
      archive.file = null;
      archive.status = state.abort ? "aborted" : archive.failCount > 0 ? "warn" : "done";
      refreshArchiveStatus(archive);
    }

    function finishImport() {
      var duplicates = Object.keys(moduleCounts)
        .map(function (key) {
          return moduleCounts[key];
        })
        .filter(function (entry) {
          return entry.count > 1;
        });

      var targetTab = "ok";
      var message =
        "批次「" +
        batchName +
        "」导入完成：" +
        (multi ? archives.length + " 个压缩包，" : "") +
        "成功 " +
        ok +
        " 份（新建学生 " +
        created +
        "，替换旧报告 " +
        replaced +
        "），失败 " +
        failures.length +
        " 份。";
      if (state.abort) {
        targetTab = "error";
        message = "上传被中断（" + message + "），请重新登录后再试。";
      } else if (failures.length > 0) {
        targetTab = "warn";
      }
      setAlert(resultBox, message, targetTab);

      if (duplicates.length > 0) {
        var dup = document.createElement("p");
        dup.className = "alert alert-warn";
        dup.style.marginTop = "10px";
        dup.textContent =
          "有 " +
          duplicates.length +
          " 个「学号 + 模块」在同一批次里出现了多次，最终保留最后上传的一份：" +
          duplicates
            .slice(0, 10)
            .map(function (entry) {
              return entry.studentId + "（" + entry.module + "）";
            })
            .join("、") +
          (duplicates.length > 10 ? " 等" : "");
        resultBox.appendChild(dup);
      }

      if (failures.length > 0 || skipped.length > 0) renderFailures(failures, skipped);

      state.importing = false;
      startButton.disabled = true;
      zipInput.value = "";
      zipInput.disabled = false;
      batchInput.disabled = false;
      if (!state.abort) {
        loadStudents();
        loadBatches();
      }
    }

    (async function runAll() {
      for (var index = 0; index < archives.length; index += 1) {
        if (state.abort) break;
        await runArchive(archives[index]);
      }
    })().then(finishImport);
  });

  window.addEventListener("beforeunload", function (event) {
    if (!state.importing) return;
    event.preventDefault();
    event.returnValue = "";
  });

  /* ---------------- 启动 ---------------- */

  api("/api/admin/state")
    .then(function (result) {
      if (!result.response.ok || !result.data) {
        $("viewAdminLoading").classList.add("hidden");
        enterAuth("login");
        return;
      }
      if (result.data.loggedIn) enterConsole();
      else if (!result.data.initialized) enterAuth("setup");
      else enterAuth("login");
    })
    .catch(function () {
      $("viewAdminLoading").classList.add("hidden");
      enterAuth("login");
    });
})();
