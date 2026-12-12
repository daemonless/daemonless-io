document$.subscribe(function() {
  var tables = document.querySelectorAll("article table:not([class])")
  tables.forEach(function(table) {
    if (table.closest(".no-sort, .runtime-comparison-wrap")) return
    var ths = Array.prototype.slice.call(table.querySelectorAll("thead tr:first-child th"))
    if (ths.length <= 2 || ths.every(function(th) { return !th.textContent.trim() })) return
    ths.forEach(function(th) {
      var label = th.textContent.trim().toLowerCase()
      if (!label || label === "logo" || label === "links") {
        th.setAttribute("data-sort-method", "none")
      }
    })
    new Tablesort(table)
  })
})
