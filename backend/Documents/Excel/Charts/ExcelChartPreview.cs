using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Preview;

namespace Hive.Documents.Excel.Charts;

sealed record ExcelChartMarker(int Row, int Column, double X, double Y);
sealed record ExcelChartAnchor(ExcelChartMarker From, ExcelChartMarker? To, double? Width, double? Height);
sealed record ExcelChart(string Id, string Name, ExcelChartAnchor? Anchor, string? Title, ExcelChartLegend? Legend,
    ExcelChartGroup[]? Groups, ExcelChartAxis[]? Axes, string? Blanks, string? Issue, string? Background = null,
    string[]? Notices = null, bool Date1904 = false);
sealed record ExcelChartLegend(string Position, int[] Excluded, bool Overlay);
sealed record ExcelChartGroup(string Kind, string Grouping, uint[] Axes, ExcelChartSeries[] Series, double? Gap,
    double? Overlap, double? FirstSliceAngle, double? HoleSize, string? Variant,
    double? BubbleScale, string? BubbleSizeRepresents, bool ShowNegativeBubbles);
sealed record ExcelChartAxis(uint Id, string Kind, string Position, string? Title, double? Minimum, double? Maximum,
    double? Unit, double? LogBase, bool Reverse, bool Labels, bool Grid, bool Visible, string? Format, int? TickSkip,
    double? CrossesAt, string? Crosses, bool Between, string? TimeUnit, string? LabelPosition, string? AxisColor);
sealed record ExcelChartSeries(int Index, int Order, string Name, string Color, string? LineColor, double? LineWidth,
    string? Dash, bool Smooth, string? Marker, double? MarkerSize, string? MarkerFill, string? MarkerLine,
    ExcelChartPoint[] Points, string? Format);
sealed record ExcelChartPoint(int Index, string? Category, double? CategoryValue, double? X, double? Value, double? Size,
    string? Color, string? Label, string? LabelPosition, double? Explosion, bool Hidden, string? LabelColor, bool LabelLegendKey);

sealed class ExcelChartPreview(OpenXmlPackage package, ExcelChartSource source, Func<double, string?, string> formatNumber, bool date1904)
{
    const int MaxCharts = 48;
    const int MaxSeries = 48;
    const int MaxPoints = 2500;
    const long PartLimit = 4 * 1024 * 1024;
    const double EmuPerPixel = 9525;
    static readonly string[] Palette = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"];
    Dictionary<string, string>? theme;
    int chartsRead;
    int remainingPoints = 40_000;
    int remainingText = 2_000_000;

    public ExcelChart[]? Read(string sheetPath, XElement sheet, string sheetName)
    {
        var charts = new List<ExcelChart>();
        foreach (var drawing in sheet.Children("drawing"))
        {
            var path = LinkedPart(sheetPath, drawing.Attr("id"), "drawing");
            var root = ReadPart(path, "wsDr");
            if (root == null || path == null)
            {
                package.Warnings.Add("部分工作表绘图部件无法读取。");
                continue;
            }
            if (root.Elements().Any(anchor => anchor.Elements().Any(shape => shape.Name.LocalName is "pic" or "sp" or "grpSp" or "cxnSp")))
                package.Warnings.Add("部分工作表中的图片或绘图形状未显示。");
            foreach (var anchor in root.Elements().Where(node => node.Name.LocalName is "twoCellAnchor" or "oneCellAnchor" or "absoluteAnchor"))
            {
                var frame = anchor.DescendantsNamed("graphicFrame").FirstOrDefault();
                var reference = frame.DescendantsNamed("chart").FirstOrDefault();
                if (reference == null) continue;
                if (++chartsRead > MaxCharts)
                {
                    package.Warnings.Add($"每个工作簿最多预览 {MaxCharts} 张 Excel 图表。");
                    return charts.Count > 0 ? charts.ToArray() : null;
                }
                var properties = frame.Child("nvGraphicFramePr").Child("cNvPr");
                if (properties.Attr("hidden") is "1" or "true") continue;
                var id = $"chart-{chartsRead}";
                var name = Text(properties.Attr("name")) ?? "图表 " + chartsRead;
                var position = Anchor(anchor, frame);
                var chartPath = LinkedPart(path, reference.Attr("id"), "chart");
                var title = (string?)null;
                try
                {
                    var document = ReadPart(chartPath, "chartSpace");
                    var chart = document.Child("chart");
                    title = Caption(chart.Child("title"), sheetName);
                    var plot = chart.Child("plotArea");
                    if (plot == null)
                    {
                        var modern = reference.Name.NamespaceName.Contains("chartex", StringComparison.OrdinalIgnoreCase);
                        charts.Add(Unsupported(id, name, position, title, modern ? "新版 Excel 图表类型（ChartEx）" : "图表部件缺失或不可读"));
                        continue;
                    }
                    charts.Add(ReadChart(id, name, position, title, document!, chart!, plot, sheetName));
                }
                catch (XmlException)
                {
                    charts.Add(Unsupported(id, name, position, title, "图表 XML 数据无法读取"));
                }
            }
        }
        return charts.Count == 0 ? null : charts.ToArray();
    }

    ExcelChart ReadChart(string id, string name, ExcelChartAnchor? anchor, string? title, XElement document, XElement chart,
        XElement plot, string owner)
    {
        var elements = plot.Elements().Where(item => item.Name.LocalName.EndsWith("Chart", StringComparison.Ordinal)).ToArray();
        var unknown = elements.Where(item => Kind(item) == null).Select(item => item.Name.LocalName).Distinct().ToArray();
        if (elements.Length == 0 || unknown.Length > 0) return Unsupported(id, name, anchor, title,
            unknown.Length == 0 ? "缺少可读取的图表类型" : string.Join("、", unknown.Select(TypeName)));
        if (chart.Child("pivotFmts") != null || document.Child("pivotSource") != null)
            return Unsupported(id, name, anchor, title, "数据透视图");
        if (title == null && !Flag(chart, "autoTitleDeleted"))
        {
            var only = elements.SelectMany(item => item.Children("ser")).Take(2).ToArray();
            if (only.Length == 1 && chart.Child("title") != null) title = Caption(only[0].Child("tx"), owner);
        }
        var counts = elements.SelectMany(item => item.Children("ser")).Take(MaxSeries + 1).Count();
        if (counts > MaxSeries) return Unsupported(id, name, anchor, title, $"数据系列超过 {MaxSeries} 个");
        var visibleOnly = chart.Child("plotVisOnly")?.Enabled() != false;
        var notices = new HashSet<string>();
        var axes = plot.Elements().Where(element => element.Name.LocalName is "catAx" or "valAx" or "dateAx")
            .Select(axis => ReadAxis(axis, owner)).ToArray();
        if (elements.Length > 1 && (elements.Any(item => Kind(item) is "pie" or "doughnut" or "radar") ||
            elements.Select(Kind).Distinct().Count() > 1 && elements.Any(item => Kind(item) is "bar" or "scatter" or "bubble")))
            return Unsupported(id, name, anchor, title, "此组图表类型的组合");
        if (elements.Any(element => element.DescendantsNamed("multiLvlStrRef").Any()))
            return Unsupported(id, name, anchor, title, "多级分类坐标轴");
        var groups = new List<ExcelChartGroup>();
        foreach (var element in elements)
        {
            var kind = Kind(element)!;
            var series = new List<ExcelChartSeries>();
            foreach (var item in element.Children("ser"))
            {
                var data = ReadSeries(item, element, kind, owner, visibleOnly, series.Count, notices);
                if (data == null) return Unsupported(id, name, anchor, title, $"数据点无法读取或超过预览上限（单系列最多 {MaxPoints} 点）");
                series.Add(data);
            }
            groups.Add(new(kind, Val(element, "grouping") ?? "standard",
                element.Children("axId").Select(axis => AxisId(axis.Attr("val"))).ToArray(),
                series.OrderBy(item => item.Order).ToArray(), Num(element, "gapWidth"), Num(element, "overlap"),
                Num(element, "firstSliceAng"), Num(element, "holeSize"), kind switch
                {
                    "scatter" => Val(element, "scatterStyle"),
                    "radar" => Val(element, "radarStyle"),
                    _ => null,
                }, Num(element, "bubbleScale"), Val(element, "sizeRepresents"), Flag(element, "showNegBubbles")));
        }
        if (chart.Child("view3D") != null || groups.Any(group => group.Kind == "bubble" &&
            elements.Any(element => Flag(element, "bubble3D") || element.Children("ser").Any(item => Flag(item, "bubble3D")))))
            notices.Add("立体效果以二维显示");
        if (plot.Child("layout").Child("manualLayout") != null || chart.Child("legend").Child("layout").Child("manualLayout") != null)
            notices.Add("自定义绘图区或图例位置使用自动排版");
        if (document.DescendantsNamed("gradFill").Any() || document.DescendantsNamed("pattFill").Any() || document.DescendantsNamed("blipFill").Any())
            notices.Add("渐变、图案或图片填充未还原");
        if (chart.Child("title").Child("layout").Child("manualLayout") != null || chart.Child("legend").Child("txPr") != null ||
            chart.Child("title").Child("tx").Child("rich").DescendantsNamed("rPr").Any())
            notices.Add("部分自定义字体和文字排版未还原");
        var legend = chart.Child("legend");
        return new(id, name, anchor, title, legend == null ? null : new(Val(legend, "legendPos") ?? "r",
            legend.Children("legendEntry").Where(item => Flag(item, "delete")).Select(item => Val(item, "idx").Integer(-1)).ToArray(),
            Flag(legend, "overlay")), groups.ToArray(), axes, Val(chart, "dispBlanksAs") ?? "gap", null,
            Color(document.Child("spPr")), notices.Count > 0 ? notices.ToArray() : null, date1904);
    }

    ExcelChartAxis ReadAxis(XElement axis, string owner)
    {
        var scaling = axis.Child("scaling");
        return new(AxisId(Val(axis, "axId")), axis.Name.LocalName, Val(axis, "axPos") ?? "l", Caption(axis.Child("title"), owner),
            Num(scaling, "min"), Num(scaling, "max"), Num(axis, "majorUnit"), Num(scaling, "logBase"),
            Val(scaling, "orientation") == "maxMin", Val(axis, "tickLblPos") != "none", axis.Child("majorGridlines") != null,
            !Flag(axis, "delete"), Text(axis.Child("numFmt").Attr("formatCode"), 100), Val(axis, "tickLblSkip").Number() is double skip
                ? (int)Math.Clamp(skip, 1, MaxPoints) : null, Num(axis, "crossesAt"), Val(axis, "crosses"),
            Val(axis, "crossBetween") == "between", Val(axis, "majorTimeUnit") ?? Val(axis, "baseTimeUnit"), Val(axis, "tickLblPos"),
            Color(axis.Child("spPr").Child("ln")));
    }

    ExcelChartSeries? ReadSeries(XElement series, XElement group, string kind, string owner, bool visibleOnly, int fallbackIndex,
        HashSet<string> notices)
    {
        var index = Val(series, "idx").Integer(fallbackIndex);
        var order = Val(series, "order").Integer(fallbackIndex);
        var pie = kind is "pie" or "doughnut";
        var xy = kind is "scatter" or "bubble";
        var values = ReadData(series.Child(xy ? "yVal" : "val"), owner, numeric: true, notices);
        var categories = xy ? ReadData(series.Child("xVal"), owner, numeric: true, notices)
            : ReadData(series.Child("cat"), owner, numeric: null, notices);
        var sizes = kind == "bubble" ? ReadData(series.Child("bubbleSize"), owner, numeric: true, notices) : new Data([], null);
        if (values == null || categories == null || sizes == null) return null;
        var count = Math.Max(values.Points.Length, Math.Max(categories.Points.Length, sizes.Points.Length));
        if ((remainingPoints -= count) < 0) return null;
        var shape = series.Child("spPr");
        var line = shape.Child("ln");
        var color = Color(shape) ?? Color(line) ?? SeriesColor(index);
        var marker = series.Child("marker");
        var seriesLabels = series.Child("dLbls");
        var groupLabels = group.Child("dLbls");
        var ownName = Caption(series.Child("tx"), owner);
        var name = string.IsNullOrEmpty(ownName) ? "系列 " + (order + 1) : ownName;
        var styled = PointOverrides(series, "dPt");
        var overrides = PointOverrides(seriesLabels, "dLbl");
        var groupOverrides = PointOverrides(groupLabels, "dLbl");
        var points = new ExcelChartPoint[count];
        var numericScale = values.Points.Aggregate(1d, (max, point) => Math.Max(max, Math.Abs(point.Number ?? 0)));
        var numericTotal = values.Points.Where((point, index) => !visibleOnly || !point.Hidden && !At(categories.Points, index).Hidden)
            .Sum(point => Math.Abs(point.Number ?? 0) / numericScale);
        var varyColors = Flag(group, "varyColors", pie);
        for (var point = 0; point < points.Length; point++)
        {
            var value = At(values.Points, point);
            var category = At(categories.Points, point);
            var size = At(sizes.Points, point);
            var style = styled.GetValueOrDefault(point);
            var labelSources = new[] { overrides.GetValueOrDefault(point), groupOverrides.GetValueOrDefault(point), seriesLabels, groupLabels };
            var pointColor = Color(style.Child("spPr")) ?? Color(style.Child("spPr").Child("ln")) ??
                (varyColors ? SeriesColor(point) : null);
            var categoryText = xy ? null : category.Text ?? (categories.Points.Length == 0 ? (point + 1).ToString() : null);
            var (label, labelPosition, labelColor, labelLegendKey) = Label(labelSources, owner, name, values.Format, categoryText,
                value.Number, size.Number, numericTotal == 0 ? null : Math.Abs((value.Number ?? 0) / numericScale) / numericTotal);
            if ((remainingText -= (categoryText?.Length ?? 0) + (label?.Length ?? 0)) < 0) return null;
            points[point] = new(point, categoryText, xy ? null : category.Number, xy ? category.Number ?? (categories.Points.Length == 0 ? point + 1 : null) : null,
                value.Number, size.Number, pointColor, label, labelPosition, Num(style, "explosion") ?? Num(series, "explosion"),
                visibleOnly && (value.Hidden || category.Hidden || size.Hidden), labelColor, labelLegendKey);
        }
        if (series.DescendantsNamed("trendline").Any() || series.DescendantsNamed("errBars").Any()) notices.Add("趋势线和误差线未显示");
        if (groupLabels.DescendantsNamed("showDataLabelsRange").Any() || seriesLabels.DescendantsNamed("showDataLabelsRange").Any())
            notices.Add("来自单元格区域的扩展数据标签未显示");
        var symbol = Val(marker, "symbol") ?? (Flag(group, "marker") ? "auto" : null);
        return new(index, order, name, color, line.Child("noFill") == null ? Color(line) : "none", Emu(line.Attr("w")),
            Val(line, "prstDash"), Flag(series, "smooth", Flag(group, "smooth")), symbol, Num(marker, "size") * 4 / 3,
            Color(marker.Child("spPr")), Color(marker.Child("spPr").Child("ln")), points, values.Format);
    }

    (string?, string?, string?, bool) Label(XElement?[] nodes, string owner, string series, string? numberFormat, string? category,
        double? value, double? bubbleSize, double? share)
    {
        XElement? Property(string key) => nodes.Select(node => node.Child(key)).FirstOrDefault(node => node != null);
        if (Property("delete")?.Enabled() == true) return (null, null, null, false);
        var text = Caption(Property("tx"), owner);
        var position = Property("dLblPos").Attr("val");
        var color = Color(Property("txPr").DescendantsNamed("defRPr").FirstOrDefault());
        var legendKey = Property("showLegendKey")?.Enabled() == true;
        if (text != null) return (text, position, color, legendKey);
        var format = Text(Property("numFmt").Attr("formatCode"), 100);
        var parts = new List<string>();
        if (Property("showSerName")?.Enabled() == true) parts.Add(series);
        if (Property("showCatName")?.Enabled() == true && category != null) parts.Add(category);
        if (Property("showVal")?.Enabled() == true && value is double number) parts.Add(formatNumber(number, format ?? numberFormat));
        if (Property("showPercent")?.Enabled() == true && value != null && share is double rate)
            parts.Add(formatNumber(rate, format?.Contains('%') == true ? format : "0%"));
        if (Property("showBubbleSize")?.Enabled() == true && bubbleSize is double size) parts.Add(formatNumber(size, format));
        if (parts.Count == 0) return (null, position, color, legendKey);
        var separatorElement = Property("separator");
        var separator = Text(separatorElement.Attr("val") ?? separatorElement?.Value, 16) ?? ", ";
        var label = string.Join(separator, parts);
        return (Text(label), position, color, legendKey);
    }

    sealed record Data(ExcelChartDatum[] Points, string? Format);

    Data? ReadData(XElement? container, string owner, bool? numeric, HashSet<string> notices)
    {
        var entry = container?.Elements().FirstOrDefault(node => node.Name.LocalName is "numRef" or "strRef" or "numLit" or "strLit");
        if (entry == null) return new([], null);
        var cache = entry.Child("numCache") ?? entry.Child("strCache") ?? entry;
        var expression = entry.Child("f")?.Value;
        var isNumeric = numeric ?? entry.Name.LocalName.StartsWith("num", StringComparison.Ordinal);
        var format = Text(cache.Child("formatCode")?.Value, 100);
        var current = source.Read(expression, owner, numeric == true, MaxPoints);
        if (current != null) return new(current, format);
        var points = cache.Children("pt").Take(MaxPoints + 1).ToArray();
        var maxIndex = points.Select(point => point.Attr("idx").Integer(-1)).DefaultIfEmpty(-1).Max();
        var count = Math.Max(Val(cache, "ptCount").Integer(), maxIndex >= MaxPoints ? MaxPoints + 1 : maxIndex + 1);
        if (points.Length > MaxPoints || count > MaxPoints) return null;
        if (expression != null && points.Length == 0) return null;
        if (expression != null) notices.Add("部分引用按工作簿保存的图表缓存显示");
        var values = Enumerable.Repeat(new ExcelChartDatum(null, null), count).ToArray();
        foreach (var item in points)
        {
            var index = item.Attr("idx").Integer(-1);
            if (index < 0 || index >= count) continue;
            var raw = Text(item.Child("v")?.Value);
            var number = isNumeric ? raw.Number() : null;
            values[index] = new(number, number is double value ? formatNumber(value, format) : isNumeric ? null : raw);
        }
        return new(values, format);
    }

    string? Caption(XElement? value, string owner)
    {
        var tx = value.Child("tx") ?? value;
        if (tx.Child("rich") is { } rich)
            return Text(string.Join("\n", rich.Children("p").Select(paragraph => string.Concat(paragraph.Elements()
                .Select(run => run.Name.LocalName == "br" ? "\n" : run.Child("t")?.Value)))));
        var reference = tx.Child("strRef");
        var live = source.Read(reference.Child("f")?.Value, owner, numeric: false, 1);
        return Text(live?.FirstOrDefault()?.Text ?? reference.Child("strCache").Child("pt").Child("v")?.Value ?? tx.Child("v")?.Value);
    }

    string? Color(XElement? properties)
    {
        var solid = properties.Child("solidFill");
        var color = solid?.Elements().FirstOrDefault();
        var value = color.Attr("val");
        var baseColor = color?.Name.LocalName switch
        {
            "srgbClr" => XmlValues.Hex(value),
            "sysClr" => XmlValues.Hex(color.Attr("lastClr")),
            "schemeClr" => Theme().GetValueOrDefault(value ?? ""),
            _ => null,
        };
        if (baseColor == null) return null;
        var rgb = Convert.ToInt32(baseColor[1..], 16);
        var tint = Math.Clamp(Num(color, "tint") / 100000 ?? 0, 0, 1);
        var shade = Math.Clamp(Num(color, "shade") / 100000 ?? 1, 0, 1);
        var alpha = Math.Clamp(Num(color, "alpha") / 100000 ?? 1, 0, 1);
        var lumMod = Math.Clamp(Num(color, "lumMod") / 100000 ?? 1, 0, 1);
        var lumOff = Math.Clamp(Num(color, "lumOff") / 100000 ?? 0, 0, 1);
        int Channel(int shift)
        {
            var component = rgb >> shift & 0xff;
            return (int)Math.Clamp(Math.Round(((component + (255 - component) * tint) * shade) * lumMod + 255 * lumOff), 0, 255);
        }
        return $"#{Channel(16):x2}{Channel(8):x2}{Channel(0):x2}{(alpha < 1 ? ((int)Math.Round(255 * alpha)).ToString("x2") : "")}";
    }

    Dictionary<string, string> Theme()
    {
        if (theme != null) return theme;
        theme = new(StringComparer.Ordinal) { ["dk1"] = "#000000", ["lt1"] = "#ffffff", ["dk2"] = "#44546a", ["lt2"] = "#e7e6e6" };
        for (var i = 0; i < Palette.Length; i++) theme["accent" + (i + 1)] = Palette[i];
        var colors = ReadPart(package.TypedPartOfType(package.MainPart, "theme"), "theme").Child("themeElements").Child("clrScheme");
        foreach (var item in colors?.Elements() ?? [])
            if ((XmlValues.Hex(item.Child("srgbClr").Attr("val")) ?? XmlValues.Hex(item.Child("sysClr").Attr("lastClr"))) is { } color)
                theme[item.Name.LocalName] = color;
        theme["tx1"] = theme["dk1"]; theme["tx2"] = theme["dk2"]; theme["bg1"] = theme["lt1"]; theme["bg2"] = theme["lt2"];
        return theme;
    }

    string SeriesColor(int index)
    {
        index = Math.Max(0, index);
        var color = Theme()["accent" + (index % Palette.Length + 1)];
        if (index < Palette.Length) return color;
        var rgb = Convert.ToInt32(color[1..], 16);
        var lightness = index / Palette.Length % 2 == 0 ? .75 : 1.25;
        int Channel(int shift) => (int)Math.Clamp((rgb >> shift & 255) * lightness, 0, 255);
        return $"#{Channel(16):x2}{Channel(8):x2}{Channel(0):x2}";
    }

    static Dictionary<int, XElement> PointOverrides(XElement? node, string name) => node.Children(name).Take(MaxPoints)
        .DistinctBy(item => Val(item, "idx").Integer(-1)).ToDictionary(item => Val(item, "idx").Integer(-1));
    static ExcelChartDatum At(ExcelChartDatum[] points, int index) => index < points.Length ? points[index] : new(null, null);
    static string? Kind(XElement element) => element.Name.LocalName switch
    {
        "barChart" => Val(element, "barDir") == "bar" ? "bar" : "column",
        "lineChart" => "line", "areaChart" => "area", "pieChart" => "pie", "doughnutChart" => "doughnut",
        "scatterChart" => "scatter", "bubbleChart" => "bubble", "radarChart" => "radar", _ => null,
    };
    static string TypeName(string type) => type switch
    {
        "bar3DChart" => "三维柱形图或条形图", "line3DChart" => "三维折线图", "area3DChart" => "三维面积图",
        "pie3DChart" => "三维饼图", "surfaceChart" or "surface3DChart" => "曲面图", "stockChart" => "股价图",
        "ofPieChart" => "复合饼图", _ => Text(type, 80) ?? "未知类型",
    };
    static ExcelChart Unsupported(string id, string name, ExcelChartAnchor? anchor, string? title, string issue) =>
        new(id, name, anchor, title, null, null, null, null, issue);
    XElement? ReadPart(string? path, string expected)
    {
        try { return path != null && package.Xml(path, PartLimit) is { } root && root.Name.LocalName == expected ? root : null; }
        catch (XmlException) { return null; }
    }
    string? LinkedPart(string owner, string? id, string type)
    {
        try { return package.TypedLinkedPart(owner, id, type); }
        catch (XmlException) { return null; }
    }
    static ExcelChartAnchor? Anchor(XElement element, XElement? frame)
    {
        var from = Marker(element.Child("from"));
        var to = Marker(element.Child("to"));
        var pos = element.Child("pos");
        var ext = element.Child("ext") ?? frame.Child("xfrm").Child("ext");
        if (from == null && pos != null) from = new(1, 1, Emu(pos.Attr("x")) ?? 0, Emu(pos.Attr("y")) ?? 0);
        return from != null ? new(from, to, Emu(ext.Attr("cx")), Emu(ext.Attr("cy"))) : null;
    }
    static ExcelChartMarker? Marker(XElement? node) => node == null ? null : new(
        Math.Clamp(node.Child("row")?.Value.Integer() ?? 0, 0, 1048575) + 1,
        Math.Clamp(node.Child("col")?.Value.Integer() ?? 0, 0, 16383) + 1,
        Emu(node.Child("colOff")?.Value) ?? 0, Emu(node.Child("rowOff")?.Value) ?? 0);
    static double? Emu(string? value) => value.Number() is double emu ? Math.Clamp(emu / EmuPerPixel, -100_000, 100_000) : null;
    static uint AxisId(string? value) => uint.TryParse(value, out var id) ? id : 0;
    static string? Val(XElement? node, string key) => node.Child(key).Attr("val");
    static double? Num(XElement? node, string key) => Val(node, key).Number();
    static bool Flag(XElement? node, string key, bool fallback = false) => node.Child(key)?.Enabled() ?? fallback;
    static string? Text(string? text, int limit = 360) => text != null && text.Length > limit ? text[..limit] : text;
}
