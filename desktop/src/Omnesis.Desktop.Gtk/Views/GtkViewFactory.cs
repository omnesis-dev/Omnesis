// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Shared.Protocol;

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class GtkViewFactory(Kit kit, Tray tray) : INodeViewFactory
{
    public INodeView<WindowProps> Window() => new WindowView(kit);

    public INodeView<SidebarProps> Sidebar() => new SidebarView(kit);

    public INodeView<NavItemProps> NavItem(NavItemEvents events) => new NavItemView(events, kit);

    public INodeView<NavSectionProps> NavSection(NavSectionEvents events) => new NavSectionView(events);

    public INodeView<ConversationItemProps> ConversationItem(ConversationItemEvents events) => new ConversationItemView(events, kit);

    public INodeView<SidebarStatusProps> SidebarStatus(SidebarStatusEvents events) => new SidebarStatusView(events);

    public INodeView<TrayProps> Tray(TrayEvents events) => new TrayView(events, tray);

    public INodeView<PageStackProps> PageStack(PageStackEvents events) => new PageStackView(events, kit);

    public INodeView<PageProps> Page(PageEvents events) => new PageView(events, kit);

    public INodeView<DialogProps> Dialog(DialogEvents events) => new DialogView(events, kit);

    public INodeView<AlertProps> Alert(AlertEvents events) => new AlertView(events, kit);

    public INodeView<GroupProps> Group() => new GroupView(kit);

    public INodeView<StackProps> Stack() => new StackView();

    public INodeView<SplitProps> Split(SplitEvents events) => new SplitView(events, kit);

    public INodeView<GridProps> Grid() => new GridView();

    public INodeView<TileProps> Tile(TileEvents events) => new TileView(events, kit);

    public INodeView<CardProps> Card(CardEvents events) => new CardView(events);

    public INodeView<DividerProps> Divider() => new DividerView();

    public INodeView<TabsProps> Tabs(TabsEvents events) => new TabsView(events, kit);

    public INodeView<RowProps> Row(RowEvents events) => new RowView(events, kit);

    public INodeView<ExpanderProps> Expander(ExpanderEvents events) => new ExpanderView(events, kit);

    public INodeView<SwitchRowProps> SwitchRow(SwitchRowEvents events) => new SwitchRowView(events, kit);

    public INodeView<CheckRowProps> CheckRow(CheckRowEvents events) => new CheckRowView(events, kit);

    public INodeView<SelectRowProps> SelectRow(SelectRowEvents events) => new SelectRowView(events, kit);

    public INodeView<RadioGroupProps> RadioGroup(RadioGroupEvents events) => new RadioGroupView(events, kit);

    public INodeView<TextRowProps> TextRow(TextRowEvents events) => new TextRowView(events);

    public INodeView<SliderRowProps> SliderRow(SliderRowEvents events) => new SliderRowView(events, kit);

    public INodeView<TextProps> Text(TextEvents events) => new TextView(events, kit);

    public INodeView<RichTextProps> RichText(RichTextEvents events) => new RichTextView(events, kit);

    public INodeView<ImageProps> Image(ImageEvents events) => new ImageView(events, kit.Assets);

    public INodeView<IconProps> Icon() => new IconView(kit);

    public INodeView<BadgeProps> Badge() => new BadgeView(kit);

    public INodeView<ButtonProps> Button(ButtonEvents events) => new ButtonView(events, kit);

    public INodeView<MenuButtonProps> MenuButton(MenuButtonEvents events) => new MenuButtonView(events, kit);

    public INodeView<SearchFieldProps> SearchField(SearchFieldEvents events) => new SearchFieldView(events);

    public INodeView<ChipsProps> Chips(ChipsEvents events) => new ChipsView(events, kit);

    public INodeView<ThumbnailsProps> Thumbnails(ThumbnailsEvents events) => new ThumbnailsView(events, kit);

    public INodeView<StatusCardProps> StatusCard(StatusCardEvents events) => new StatusCardView(events, kit);

    public INodeView<ProgressProps> Progress() => new ProgressView();

    public INodeView<StepsProps> Steps() => new StepsView();

    public INodeView<SkeletonProps> Skeleton() => new SkeletonView();

    public INodeView<EmptyProps> Empty() => new EmptyView();

    public INodeView<CodeProps> Code(CodeEvents events) => new CodeView(events, kit);

    public INodeView<QrProps> Qr() => new QrView();

    public INodeView<FactsProps> Facts() => new FactsView();

    public INodeView<TableProps> Table(TableEvents events) => new TableView(events, kit);

    public INodeView<TimelineProps> Timeline() => new TimelineView(kit);

    public INodeView<TimelineItemProps> TimelineItem(TimelineItemEvents events) => new TimelineItemView(events, kit);

    public INodeView<TrailProps> Trail() => new TrailView(kit);

    public INodeView<TrailItemProps> TrailItem(TrailItemEvents events) => new TrailItemView(events, kit);

    public INodeView<RemarkProps> Remark(RemarkEvents events) => new RemarkView(events, kit);

    public INodeView<QuotationProps> Quotation(QuotationEvents events) => new QuotationView(events, kit);

    public INodeView<LandingProps> Landing() => new LandingView();

    public INodeView<DiffProps> Diff() => new DiffView(kit);

    public INodeView<MeterProps> Meter(MeterEvents events) => new MeterView(events, kit);

    public INodeView<HistogramProps> Histogram() => new HistogramView();

    public INodeView<TranscriptProps> Transcript(TranscriptEvents events) => new TranscriptView(events, kit);

    public INodeView<UserMessageProps> UserMessage(UserMessageEvents events) => new UserMessageView(events, kit);

    public INodeView<AnswerProps> Answer(AnswerEvents events) => new AnswerView(events, kit);

    public INodeView<ToolActivityProps> ToolActivity(ToolActivityEvents events) => new ToolActivityView(events, kit);

    public INodeView<ComposerProps> Composer(ComposerEvents events) => new ComposerView(events, kit);
}
