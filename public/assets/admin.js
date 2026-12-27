(function () {
  "use strict";

  var $ = function (id) {
    return document.getElementById(id);
  };

  var state = {
    mode: "login",
    students: [],
    batches: [],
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

  function refreshBatchOptions() {
    var select = $("batchFilter");
    var current = select.value;

    var batches = state.batches.slice();
    state.students.forEach(function (item) {
      (item.reports || []).forEach(function (report) {
        if (report.batchName && batches.indexOf(report.batchName) === -1) batches.push(report.batchName);
      });
    });

    select.textContent = "";
    var all = document.createElement("option");
    all.value = "";
    all.textContent = "全部批次";
    select.appendChild(all);
    batches.forEach(function (value) {
      var option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });

    select.value = batches.indexOf(current) >= 0 ? current : "";
  }

  function buildReportCell(reports, batchFilter) {
    var cell = document.createElement("td");
    var visible = (reports || []).filter(function (report) {
      return !batchFilter || report.batchName === batchFilter;
    });

    if (visible.length === 0) {
      var miss = document.createElement("span");
      miss.className = "badge badge-miss";
      miss.textContent = batchFilter ? batchFilter + " 缺" : "缺失";
      cell.appendChild(miss);
      return cell;
    }

    // 一个批次一行：批次名 + 该批次下的模块徽章，方便一眼核对每批是否齐全
    var groups = [];
    var index = Object.create(null);
    visible.forEach(function (report) {
      var key = report.batchName || "";
      if (!index[key]) {
        index[key] = { name: key, items: [] };
        groups.push(index[key]);
      }
      index[key].items.push(report);
    });

    var wrap = document.createElement("div");
    wrap.className = "report-cell";

    groups.forEach(function (group) {
      var line = document.createElement("div");
      line.className = "report-line";

      if (!batchFilter) {
        var batch = document.createElement("span");
        batch.className = "batch-name";
        batch.textContent = group.name || "未分批";
        line.appendChild(batch);
      }

      var badges = document.createElement("span");
      badges.className = "badge-row";
      group.items.forEach(function (report) {
        var badge = document.createElement("span");
        badge.className = "badge badge-ok";
        badge.textContent = report.module;
        badge.title =
          (report.batchName ? report.batchName + " · " : "") + report.filename + " · " + formatTime(report.uploadedAt);
        badges.appendChild(badge);
      });

      line.appendChild(badges);
      wrap.appendChild(line);
    });

    cell.appendChild(wrap);
    return cell;
  }

  function renderStudents() {
    var keyword = $("studentSearch").value.trim().toLowerCase();
    var selectedClass = $("classFilter").value;
    var selectedBatch = $("batchFilter").value;

    function reportCountOf(item) {
      if (!selectedBatch) return item.reportCount || 0;
      return (item.reports || []).filter(function (report) {
        return report.batchName === selectedBatch;
      }).length;
    }

    var rows = state.students.filter(function (item) {
      if (selectedClass && (item.className || "") !== selectedClass) return false;
      if (selectedBatch && reportCountOf(item) === 0) return false;
      if (!keyword) return true;
      return (
        item.studentId.toLowerCase().indexOf(keyword) >= 0 ||
        item.name.toLowerCase().indexOf(keyword) >= 0 ||
        classLabel(item.className).toLowerCase().indexOf(keyword) >= 0
      );
    });

    var tbody = $("studentRows");
    var fragment = document.createDocumentFragment();

    function appendGroupRow(label, students, reportCount) {
      var tr = document.createElement("tr");
      tr.className = "group-row";
      var td = document.createElement("td");
      td.colSpan = 8;
      td.textContent = label + " · " + students + " 名学生 · " + reportCount + " 份报告";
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

    var filteredReports = 0;
    groups.forEach(function (group) {
      var reportCount = group.items.reduce(function (sum, item) {
        return sum + reportCountOf(item);
      }, 0);
      filteredReports += reportCount;
      appendGroupRow(classLabel(group.key), group.items.length, reportCount);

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

        tr.appendChild(buildReportCell(item.reports, selectedBatch));

        var pwdCell = document.createElement("td");
        var pwdBadge = document.createElement("span");
        pwdBadge.className = "badge " + (item.mustChangePassword ? "badge-warn" : "badge-ok");
        pwdBadge.textContent = item.mustChangePassword ? "仍为初始" : "已修改";
        pwdCell.appendChild(pwdBadge);
        tr.appendChild(pwdCell);

        var loginCell = document.createElement("td");
        loginCell.textContent = formatTime(item.lastLoginAt);
        tr.appendChild(loginCell);

        var downloadCell = document.createElement("td");
        downloadCell.className = "num";
        downloadCell.textContent = String(item.downloadCount || 0);
        tr.appendChild(downloadCell);

        var actionCell = document.createElement("td");
        var resetButton = document.createElement("button");
        resetButton.type = "button";
        resetButton.className = "btn-link";
        resetButton.textContent = "重置密码";
        resetButton.setAttribute("data-reset", item.studentId);
        actionCell.appendChild(resetButton);
        tr.appendChild(actionCell);

        fragment.appendChild(tr);
      });
    });

    tbody.textContent = "";
    tbody.appendChild(fragment);

    var allReports = state.students.reduce(function (sum, item) {
      return sum + (item.reportCount || 0);
    }, 0);
    $("tableHint").textContent =
      keyword || selectedClass || selectedBatch
        ? "筛选到 " + rows.length + " 名学生 / " + filteredReports + " 份报告"
        : "共 " + groups.length + " 个班 · " + state.students.length + " 名学生 · " + allReports + " 份报告";

    var scope = [selectedClass ? classLabel(selectedClass) : "", selectedBatch].filter(Boolean).join(" · ");
    $("exportCsv").textContent = scope ? "导出 CSV · " + scope : "导出 CSV";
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
      state.batches = result.data.batches || [];
      var stats = result.data.stats || { total: 0, reports: 0, loggedIn: 0, passwordChanged: 0 };
      $("statTotal").textContent = stats.total;
      $("statReady").textContent = stats.reports;
      $("statLogged").textContent = stats.loggedIn;
      $("statChanged").textContent = stats.passwordChanged;
      refreshClassOptions();
      refreshBatchOptions();
      renderStudents();
    });
  }

  $("studentSearch").addEventListener("input", renderStudents);
  $("classFilter").addEventListener("change", renderStudents);
  $("batchFilter").addEventListener("change", renderStudents);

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
    var batchName = $("batchFilter").value;
    if (className) params.set("class", className);
    if (batchName) params.set("batch", batchName);
    var query = params.toString();
    window.location.href = "/api/admin/export.csv" + (query ? "?" + query : "");
  });

  document.querySelectorAll(".tab").forEach(function (button) {
    button.addEventListener("click", function () {
      var target = button.getAttribute("data-tab");
      document.querySelectorAll(".tab").forEach(function (item) {
        item.classList.toggle("active", item === button);
      });
      $("tabImport").classList.toggle("hidden", target !== "import");
      $("tabStudents").classList.toggle("hidden", target !== "students");
      if (target === "students") loadStudents();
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
      if (!state.abort) loadStudents();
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
