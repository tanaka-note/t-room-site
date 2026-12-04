using TCloud.Sync.Windows;

namespace TCloud.Sync.Host;

internal sealed class MirrorHistoryForm : Form
{
    internal MirrorHistoryForm(IReadOnlyList<MirrorChange> entries)
    {
        Text = "T-Cloud 同期履歴";
        ClientSize = new(860, 470);
        MinimumSize = new(620, 260);
        StartPosition = FormStartPosition.CenterParent;
        Font = new("Yu Gothic UI", 10);
        BackColor = Color.White;

        var close = new Button { Text = "閉じる", DialogResult = DialogResult.Cancel, AutoSize = true };
        CancelButton = close;
        var footer = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, Height = 44, Padding = new(8) };
        footer.Controls.Add(close);
        Controls.Add(footer);

        if (entries.Count == 0)
        {
            var empty = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
                Text = "まだ同期履歴はありません。HDDに反映された変更がここに表示されます。" };
            Controls.Add(empty);
            empty.BringToFront();
            return;
        }

        var table = new DataGridView
        {
            Dock = DockStyle.Fill, VirtualMode = true, ReadOnly = true, MultiSelect = false,
            AllowUserToAddRows = false, AllowUserToDeleteRows = false, AllowUserToResizeRows = false,
            RowHeadersVisible = false, SelectionMode = DataGridViewSelectionMode.FullRowSelect,
            BackgroundColor = Color.White, BorderStyle = BorderStyle.None
        };
        table.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "反映日時", Width = 164 });
        table.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "操作", Width = 120 });
        table.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "HDD上のパス", AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill });
        table.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "変更前のパス", AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill });
        table.CellValueNeeded += (_, e) =>
        {
            var item = entries[e.RowIndex];
            e.Value = e.ColumnIndex switch
            {
                0 => item.AppliedAt?.ToLocalTime().ToString("yyyy/MM/dd HH:mm:ss"),
                1 => item.Kind switch
                {
                    MirrorChangeKind.Downloaded => "ダウンロード",
                    MirrorChangeKind.Updated => "更新",
                    MirrorChangeKind.Moved => "移動・名前変更",
                    MirrorChangeKind.Deleted => "削除",
                    _ => ""
                },
                2 => item.Path,
                3 => item.PreviousPath,
                _ => null
            };
        };
        table.RowCount = entries.Count;
        Controls.Add(table);
        table.BringToFront();
    }
}
