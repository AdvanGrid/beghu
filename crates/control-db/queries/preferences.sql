-- Account preferences: one row per account, made by its first change. Each change sets one
-- field (`PATCH /api/prefs`), and the last write wins.

-- name: set_comment_order :exec
-- param: github_user_id i64
-- param: comment_order Option<&str>
INSERT INTO preferences (github_user_id, comment_order) VALUES (:github_user_id, :comment_order)
ON CONFLICT (github_user_id) DO UPDATE SET comment_order = excluded.comment_order;

-- The row a key change updates, if the account has none yet.
-- name: ensure_preferences :exec
-- param: github_user_id i64
INSERT INTO preferences (github_user_id) VALUES (:github_user_id) ON CONFLICT (github_user_id) DO NOTHING;

-- One action's bindings (`action` as the web app names it): NULL for the preset's, '' for none.
-- Every other column stays as it is. An action without its CASE arm here, and in the list after
-- WHERE, changes nothing: the count is 0, which the server takes as a failure, not a write.
-- name: set_key :exec
-- param: github_user_id i64
-- param: action &str
-- param: binding Option<&str>
UPDATE preferences SET
  key_next = CASE :action WHEN 'next' THEN :binding ELSE key_next END,
  key_previous = CASE :action WHEN 'previous' THEN :binding ELSE key_previous END,
  key_first = CASE :action WHEN 'first' THEN :binding ELSE key_first END,
  key_last = CASE :action WHEN 'last' THEN :binding ELSE key_last END,
  key_open_issue = CASE :action WHEN 'openIssue' THEN :binding ELSE key_open_issue END,
  key_to_list = CASE :action WHEN 'toList' THEN :binding ELSE key_to_list END,
  key_focus_filter = CASE :action WHEN 'focusFilter' THEN :binding ELSE key_focus_filter END,
  key_create = CASE :action WHEN 'create' THEN :binding ELSE key_create END,
  key_toggle_mode = CASE :action WHEN 'toggleMode' THEN :binding ELSE key_toggle_mode END,
  key_focus_issue = CASE :action WHEN 'focusIssue' THEN :binding ELSE key_focus_issue END,
  key_collapse = CASE :action WHEN 'collapse' THEN :binding ELSE key_collapse END,
  key_expand = CASE :action WHEN 'expand' THEN :binding ELSE key_expand END,
  key_labels = CASE :action WHEN 'labels' THEN :binding ELSE key_labels END,
  key_assignees = CASE :action WHEN 'assignees' THEN :binding ELSE key_assignees END,
  key_milestone = CASE :action WHEN 'milestone' THEN :binding ELSE key_milestone END,
  key_blocked_by = CASE :action WHEN 'blockedBy' THEN :binding ELSE key_blocked_by END,
  key_blocking = CASE :action WHEN 'blocking' THEN :binding ELSE key_blocking END,
  key_relates_to = CASE :action WHEN 'relatesTo' THEN :binding ELSE key_relates_to END,
  key_comment = CASE :action WHEN 'comment' THEN :binding ELSE key_comment END,
  key_edit_title = CASE :action WHEN 'editTitle' THEN :binding ELSE key_edit_title END,
  key_close_reopen = CASE :action WHEN 'closeReopen' THEN :binding ELSE key_close_reopen END,
  key_send = CASE :action WHEN 'send' THEN :binding ELSE key_send END,
  key_save_edit = CASE :action WHEN 'saveEdit' THEN :binding ELSE key_save_edit END,
  key_cancel_edit = CASE :action WHEN 'cancelEdit' THEN :binding ELSE key_cancel_edit END,
  key_image_open = CASE :action WHEN 'imageOpen' THEN :binding ELSE key_image_open END,
  key_image_close = CASE :action WHEN 'imageClose' THEN :binding ELSE key_image_close END,
  key_scroll_down = CASE :action WHEN 'scrollDown' THEN :binding ELSE key_scroll_down END,
  key_scroll_up = CASE :action WHEN 'scrollUp' THEN :binding ELSE key_scroll_up END,
  key_zoom_in = CASE :action WHEN 'zoomIn' THEN :binding ELSE key_zoom_in END,
  key_zoom_out = CASE :action WHEN 'zoomOut' THEN :binding ELSE key_zoom_out END,
  key_zoom_reset = CASE :action WHEN 'zoomReset' THEN :binding ELSE key_zoom_reset END,
  key_zoom_fit = CASE :action WHEN 'zoomFit' THEN :binding ELSE key_zoom_fit END,
  key_out_level = CASE :action WHEN 'outLevel' THEN :binding ELSE key_out_level END,
  key_canvas_escape = CASE :action WHEN 'canvasEscape' THEN :binding ELSE key_canvas_escape END,
  key_open_fold = CASE :action WHEN 'openFold' THEN :binding ELSE key_open_fold END,
  key_part_left = CASE :action WHEN 'partLeft' THEN :binding ELSE key_part_left END,
  key_part_right = CASE :action WHEN 'partRight' THEN :binding ELSE key_part_right END,
  key_part_up = CASE :action WHEN 'partUp' THEN :binding ELSE key_part_up END,
  key_part_down = CASE :action WHEN 'partDown' THEN :binding ELSE key_part_down END,
  key_next_line = CASE :action WHEN 'nextLine' THEN :binding ELSE key_next_line END,
  key_previous_line = CASE :action WHEN 'previousLine' THEN :binding ELSE key_previous_line END,
  key_next_step = CASE :action WHEN 'nextStep' THEN :binding ELSE key_next_step END,
  key_previous_step = CASE :action WHEN 'previousStep' THEN :binding ELSE key_previous_step END,
  key_diff = CASE :action WHEN 'diff' THEN :binding ELSE key_diff END,
  key_from_older = CASE :action WHEN 'fromOlder' THEN :binding ELSE key_from_older END,
  key_from_newer = CASE :action WHEN 'fromNewer' THEN :binding ELSE key_from_newer END,
  key_to_older = CASE :action WHEN 'toOlder' THEN :binding ELSE key_to_older END,
  key_to_newer = CASE :action WHEN 'toNewer' THEN :binding ELSE key_to_newer END,
  key_next_change = CASE :action WHEN 'nextChange' THEN :binding ELSE key_next_change END,
  key_previous_change = CASE :action WHEN 'previousChange' THEN :binding ELSE key_previous_change END,
  key_pr_tab_1 = CASE :action WHEN 'prTab1' THEN :binding ELSE key_pr_tab_1 END,
  key_pr_tab_2 = CASE :action WHEN 'prTab2' THEN :binding ELSE key_pr_tab_2 END,
  key_pr_tab_3 = CASE :action WHEN 'prTab3' THEN :binding ELSE key_pr_tab_3 END,
  key_pr_tab_4 = CASE :action WHEN 'prTab4' THEN :binding ELSE key_pr_tab_4 END,
  key_pr_tab_5 = CASE :action WHEN 'prTab5' THEN :binding ELSE key_pr_tab_5 END,
  key_files_tab = CASE :action WHEN 'filesTab' THEN :binding ELSE key_files_tab END,
  key_checks_tab = CASE :action WHEN 'checksTab' THEN :binding ELSE key_checks_tab END,
  key_commits_tab = CASE :action WHEN 'commitsTab' THEN :binding ELSE key_commits_tab END,
  key_whole_description = CASE :action WHEN 'wholeDescription' THEN :binding ELSE key_whole_description END,
  key_open_on_github = CASE :action WHEN 'openOnGitHub' THEN :binding ELSE key_open_on_github END,
  key_open_folder = CASE :action WHEN 'openFolder' THEN :binding ELSE key_open_folder END,
  key_all_folders = CASE :action WHEN 'allFolders' THEN :binding ELSE key_all_folders END,
  key_pr_view = CASE :action WHEN 'prView' THEN :binding ELSE key_pr_view END,
  key_next_file = CASE :action WHEN 'nextFile' THEN :binding ELSE key_next_file END,
  key_previous_file = CASE :action WHEN 'previousFile' THEN :binding ELSE key_previous_file END,
  key_whole_file = CASE :action WHEN 'wholeFile' THEN :binding ELSE key_whole_file END,
  key_fold_group = CASE :action WHEN 'foldGroup' THEN :binding ELSE key_fold_group END,
  key_help = CASE :action WHEN 'help' THEN :binding ELSE key_help END
WHERE github_user_id = :github_user_id AND :action IN ('next', 'previous', 'first', 'last',
  'openIssue', 'toList', 'focusFilter', 'create', 'toggleMode', 'focusIssue', 'collapse', 'expand', 'labels', 'assignees',
  'milestone', 'blockedBy', 'blocking', 'relatesTo', 'comment', 'editTitle', 'closeReopen', 'send', 'saveEdit', 'cancelEdit',
  'imageOpen', 'imageClose', 'scrollDown', 'scrollUp', 'zoomIn', 'zoomOut', 'zoomReset', 'zoomFit', 'outLevel',
  'canvasEscape', 'openFold', 'partLeft', 'partRight', 'partUp', 'partDown', 'nextLine', 'previousLine',
  'nextStep', 'previousStep', 'help', 'diff', 'fromOlder', 'fromNewer', 'toOlder', 'toNewer', 'nextChange',
  'previousChange', 'prTab1', 'prTab2', 'prTab3', 'prTab4', 'prTab5', 'filesTab', 'checksTab',
  'commitsTab', 'wholeDescription', 'openOnGitHub', 'openFolder', 'allFolders', 'prView',
  'nextFile', 'previousFile', 'wholeFile', 'foldGroup');

-- The account's own bindings, by action (as the web app names it): only those it set, '' for
-- one it left unbound. An action not listed has the preset's.
-- name: key_bindings :many
-- param: github_user_id i64
SELECT 'next' AS "action!: String", key_next AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_next IS NOT NULL
UNION ALL SELECT 'previous' AS "action!: String", key_previous AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_previous IS NOT NULL
UNION ALL SELECT 'first' AS "action!: String", key_first AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_first IS NOT NULL
UNION ALL SELECT 'last' AS "action!: String", key_last AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_last IS NOT NULL
UNION ALL SELECT 'openIssue' AS "action!: String", key_open_issue AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_open_issue IS NOT NULL
UNION ALL SELECT 'toList' AS "action!: String", key_to_list AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_to_list IS NOT NULL
UNION ALL SELECT 'focusFilter' AS "action!: String", key_focus_filter AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_focus_filter IS NOT NULL
UNION ALL SELECT 'create' AS "action!: String", key_create AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_create IS NOT NULL
UNION ALL SELECT 'toggleMode' AS "action!: String", key_toggle_mode AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_toggle_mode IS NOT NULL
UNION ALL SELECT 'focusIssue' AS "action!: String", key_focus_issue AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_focus_issue IS NOT NULL
UNION ALL SELECT 'collapse' AS "action!: String", key_collapse AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_collapse IS NOT NULL
UNION ALL SELECT 'expand' AS "action!: String", key_expand AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_expand IS NOT NULL
UNION ALL SELECT 'labels' AS "action!: String", key_labels AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_labels IS NOT NULL
UNION ALL SELECT 'assignees' AS "action!: String", key_assignees AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_assignees IS NOT NULL
UNION ALL SELECT 'milestone' AS "action!: String", key_milestone AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_milestone IS NOT NULL
UNION ALL SELECT 'blockedBy' AS "action!: String", key_blocked_by AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_blocked_by IS NOT NULL
UNION ALL SELECT 'blocking' AS "action!: String", key_blocking AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_blocking IS NOT NULL
UNION ALL SELECT 'relatesTo' AS "action!: String", key_relates_to AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_relates_to IS NOT NULL
UNION ALL SELECT 'comment' AS "action!: String", key_comment AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_comment IS NOT NULL
UNION ALL SELECT 'editTitle' AS "action!: String", key_edit_title AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_edit_title IS NOT NULL
UNION ALL SELECT 'closeReopen' AS "action!: String", key_close_reopen AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_close_reopen IS NOT NULL
UNION ALL SELECT 'send' AS "action!: String", key_send AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_send IS NOT NULL
UNION ALL SELECT 'saveEdit' AS "action!: String", key_save_edit AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_save_edit IS NOT NULL
UNION ALL SELECT 'cancelEdit' AS "action!: String", key_cancel_edit AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_cancel_edit IS NOT NULL
UNION ALL SELECT 'imageOpen' AS "action!: String", key_image_open AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_image_open IS NOT NULL
UNION ALL SELECT 'imageClose' AS "action!: String", key_image_close AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_image_close IS NOT NULL
UNION ALL SELECT 'scrollDown' AS "action!: String", key_scroll_down AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_scroll_down IS NOT NULL
UNION ALL SELECT 'scrollUp' AS "action!: String", key_scroll_up AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_scroll_up IS NOT NULL
UNION ALL SELECT 'zoomIn' AS "action!: String", key_zoom_in AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_zoom_in IS NOT NULL
UNION ALL SELECT 'zoomOut' AS "action!: String", key_zoom_out AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_zoom_out IS NOT NULL
UNION ALL SELECT 'zoomReset' AS "action!: String", key_zoom_reset AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_zoom_reset IS NOT NULL
UNION ALL SELECT 'zoomFit' AS "action!: String", key_zoom_fit AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_zoom_fit IS NOT NULL
UNION ALL SELECT 'outLevel' AS "action!: String", key_out_level AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_out_level IS NOT NULL
UNION ALL SELECT 'canvasEscape' AS "action!: String", key_canvas_escape AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_canvas_escape IS NOT NULL
UNION ALL SELECT 'openFold' AS "action!: String", key_open_fold AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_open_fold IS NOT NULL
UNION ALL SELECT 'partLeft' AS "action!: String", key_part_left AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_part_left IS NOT NULL
UNION ALL SELECT 'partRight' AS "action!: String", key_part_right AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_part_right IS NOT NULL
UNION ALL SELECT 'partUp' AS "action!: String", key_part_up AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_part_up IS NOT NULL
UNION ALL SELECT 'partDown' AS "action!: String", key_part_down AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_part_down IS NOT NULL
UNION ALL SELECT 'nextLine' AS "action!: String", key_next_line AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_next_line IS NOT NULL
UNION ALL SELECT 'previousLine' AS "action!: String", key_previous_line AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_previous_line IS NOT NULL
UNION ALL SELECT 'nextStep' AS "action!: String", key_next_step AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_next_step IS NOT NULL
UNION ALL SELECT 'previousStep' AS "action!: String", key_previous_step AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_previous_step IS NOT NULL
UNION ALL SELECT 'help' AS "action!: String", key_help AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_help IS NOT NULL
UNION ALL SELECT 'diff' AS "action!: String", key_diff AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_diff IS NOT NULL
UNION ALL SELECT 'fromOlder' AS "action!: String", key_from_older AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_from_older IS NOT NULL
UNION ALL SELECT 'fromNewer' AS "action!: String", key_from_newer AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_from_newer IS NOT NULL
UNION ALL SELECT 'toOlder' AS "action!: String", key_to_older AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_to_older IS NOT NULL
UNION ALL SELECT 'toNewer' AS "action!: String", key_to_newer AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_to_newer IS NOT NULL
UNION ALL SELECT 'nextChange' AS "action!: String", key_next_change AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_next_change IS NOT NULL
UNION ALL SELECT 'previousChange' AS "action!: String", key_previous_change AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_previous_change IS NOT NULL
UNION ALL SELECT 'prTab1' AS "action!: String", key_pr_tab_1 AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_pr_tab_1 IS NOT NULL
UNION ALL SELECT 'prTab2' AS "action!: String", key_pr_tab_2 AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_pr_tab_2 IS NOT NULL
UNION ALL SELECT 'prTab3' AS "action!: String", key_pr_tab_3 AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_pr_tab_3 IS NOT NULL
UNION ALL SELECT 'prTab4' AS "action!: String", key_pr_tab_4 AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_pr_tab_4 IS NOT NULL
UNION ALL SELECT 'prTab5' AS "action!: String", key_pr_tab_5 AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_pr_tab_5 IS NOT NULL
UNION ALL SELECT 'filesTab' AS "action!: String", key_files_tab AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_files_tab IS NOT NULL
UNION ALL SELECT 'checksTab' AS "action!: String", key_checks_tab AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_checks_tab IS NOT NULL
UNION ALL SELECT 'commitsTab' AS "action!: String", key_commits_tab AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_commits_tab IS NOT NULL
UNION ALL SELECT 'wholeDescription' AS "action!: String", key_whole_description AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_whole_description IS NOT NULL
UNION ALL SELECT 'openOnGitHub' AS "action!: String", key_open_on_github AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_open_on_github IS NOT NULL
UNION ALL SELECT 'openFolder' AS "action!: String", key_open_folder AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_open_folder IS NOT NULL
UNION ALL SELECT 'allFolders' AS "action!: String", key_all_folders AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_all_folders IS NOT NULL
UNION ALL SELECT 'prView' AS "action!: String", key_pr_view AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_pr_view IS NOT NULL
UNION ALL SELECT 'nextFile' AS "action!: String", key_next_file AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_next_file IS NOT NULL
UNION ALL SELECT 'previousFile' AS "action!: String", key_previous_file AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_previous_file IS NOT NULL
UNION ALL SELECT 'wholeFile' AS "action!: String", key_whole_file AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_whole_file IS NOT NULL
UNION ALL SELECT 'foldGroup' AS "action!: String", key_fold_group AS "binding!" FROM preferences WHERE github_user_id = :github_user_id AND key_fold_group IS NOT NULL;

-- Disconnect: the account's preferences go.
-- name: delete_preferences :exec
-- param: github_user_id i64
DELETE FROM preferences WHERE github_user_id = :github_user_id;
