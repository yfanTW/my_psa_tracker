# PSA 送鑑追蹤

這是一個純前端網頁，放在 GitHub Pages 上，用來記錄每張卡片送 PSA 鑑定時各階段的日期。

- **程式碼**放在公開 repo `my_psa_tracker`，用 GitHub Pages 發布。這個 repo 裡沒有任何卡片資料。
- **卡片資料**放在私有 repo `mine_psa_tracker_data` 的 `cards.json`。網頁用你的 token 透過 GitHub API 讀寫，每次儲存都是一個 commit，所以有完整的修改歷史。
- 沒有你的 token，打開網頁只會看到設定畫面，看不到任何資料。

給其他人用的圖文說明和 SOP 在 [`guide.html`](https://yfanTW.github.io/my_psa_tracker/guide.html)（網頁「更多」選單裡也有連結）。

## 一次性設定（約 10 分鐘）

### 1. 建立私有資料 repo
1. 打開 GitHub，按 **New repository**。
2. 名稱填 `mine_psa_tracker_data`，選 **Private**。
3. 勾選 **Add a README file**（repo 不能是空的），然後建立。

### 2. 建立 Fine-grained token
1. 到 GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**。
2. Expiration：自己選，例如 1 年。到期後重新產生一個，再貼回網頁的設定裡就好。
3. Repository access：選 **Only select repositories**，只勾 `mine_psa_tracker_data`。
4. Permissions → Repository permissions → **Contents：Read and write**，其他權限都不要開。
5. 按 Generate，複製 `github_pat_…` 開頭的 token。這組 token 不要貼給任何人。

### 3. 發布網頁
1. 建立**公開** repo `my_psa_tracker`。
2. 把 `index.html`、`app.js`、`style.css` 放上去。可以直接在 GitHub 網頁上按 **Add file → Upload files**，也可以用 git：
   ```powershell
   git init
   git add index.html app.js style.css README.md
   git commit -m "PSA tracker"
   git branch -M main
   git remote add origin https://github.com/<你的帳號>/my_psa_tracker.git
   git push -u origin main
   ```
3. 到 repo 的 **Settings → Pages**，Source 選 **Deploy from a branch**，分支選 `main`、資料夾選 `/ (root)`，按 Save。
4. 等大約 1 分鐘，網址會是 `https://<你的帳號>.github.io/my_psa_tracker/`。

### 4. 第一次打開網頁
在設定畫面填入以下資料，然後按「連接並載入」：
- GitHub 帳號
- repo：`mine_psa_tracker_data`
- 分支：`main`
- 路徑：`cards.json`
- token

網頁會自動檢查 repo 是不是私有的。`cards.json` 不用自己建，第一次儲存時會自動建立。

每台裝置（電腦、手機）第一次使用時都要各輸入一次 token，之後就會記住。

## 使用方式

- **外觀與配色**：右上角的圖示可以選自動（跟系統）、淺色、深色，還有 6 種配色：PSA 紅、海軍藍、森林綠、暖米色、薰衣草紫、石墨灰。淺色不是純白、深色不是純黑，看久了比較不累。每台裝置各自記住，說明頁也會跟著同一套配色。
- **表格 / 看板 / 批次 / 統計**：左上角可以切換，網頁會記住你上次用哪一種。手機上的「表格」會變成卡片列表。
- **批次總覽**：每個送件批次一張卡片，進度條分成尚未開始、代送處理中、PSA 處理中、回程中、已完成五段，另外顯示開始日期、已經過幾天、目前最多卡在哪個階段、費用、付款和出分結果。可以隱藏已完成的批次，按「看這批的卡片」會跳到表格只看這批。
- **統計**：分數分布、圓餅圖（卡片分數佔比、進度狀態、送鑑定方案、代送）、PSA 10 比例、總花費、每張平均成本、依批次的費用、代送速度比較。統計範圍跟著目前的篩選條件走。
- **費用**：每張卡填「鑑定費」；運費、代送費、其他費用填在批次上，按張數平均分攤到每張卡。
- **付款**：表格最右邊的「付款」欄點一下就能在已付款 / 未付款之間切換，卡片編輯畫面也有勾選框；送件批次裡可以整批標成已付款或未付款。「篩選 / 排序」可以只看未付款，統計會顯示未付款的金額和張數，CSV 有「已付款」欄（Y / 空白）。
- **照片**：在卡片編輯畫面上傳卡片正面、卡片背面、評級卡正面、評級卡背面四種照片（每個位置一張，重新上傳會換掉舊的），會自動縮小後存到私有資料 repo 的 `photos/` 資料夾（只有 GitHub 模式可用）。
- **CSV**：在「更多」選單裡。可以先下載範本，用 Excel 填好再匯入。有 ID 欄的列會更新原本的卡片，沒有 ID 的會新增。中文 Excel 存的 Big5 編碼也能讀。
- **篩選 / 排序**：工具列的「篩選 / 排序」選單可以再依送鑑定方案、簽名、卡片分數（已出分 / 還沒出分 / 特定分數）、年份、目前階段、有沒有照片篩選，也能選排序方式和方向。表格的欄位標題也可以直接點：第一次小到大，第二次大到小，第三次回到預設排序。預設排序是「收件日期」：有代送收件日期就用它，沒有（直送）就用 PSA 收件日期，舊的在上面；收件日期一樣時，再依第二排序（預設 PSA 編號小到大）比，第二排序可以在選單裡改或關掉。沒有值的卡片永遠排在最後。網頁會記住篩選和排序，匯出 CSV 也照這個順序。
- **表格**：直接點日期格子就能填，留空就是沒記錄。紅色底線標示的是目前階段。
- **看板**：把卡片往右拖到某個階段，會把那個階段的日期設成今天。日期要改的話，點開卡片編輯。
- **送件批次**：同一次寄給同一家代送的卡片放成一個批次，就能一次幫整批填某個階段的日期。批次清單可以用 ↑ ↓ 調整順序，批次下拉選單和表格「依批次排序」都會照這個順序。
- **PSA 階段**：照 PSA 網站新版的進度：PSA 收件 → Order Verification → Research & ID → Auth & Grading → Encapsulation → Holder & Label Review → Grades Ready → Complete。舊資料第一次打開時會自動補上新增的階段並改名，原本的日期都會保留；改名只套用在沒自訂過名稱的階段。
- **階段設定**：可以改名、新增、刪除、調整順序。直送 PSA 的卡片，代送相關的階段留空就好。
- **目前階段**是最後一個有填日期的階段；**最後一個階段**（預設是「收到」）有填日期就算完成。eBay 直送的批次（批次名稱或代送有 eBay，或在批次裡勾「PSA Complete 就算完成」）到 Complete 有日期就算完成。
- 修改完要按「**儲存**」，或按 Ctrl+S，才會寫回 GitHub。有未儲存的修改時關閉網頁會提醒你。
- **匯出 CSV**：可以用 Excel 打開，會匯出目前篩選條件下的卡片。
- **設定 → 匯出 JSON**：手動備份。不過 GitHub 本身就有每次儲存的歷史紀錄。

## 資料格式（cards.json）

```json
{
  "version": 3,
  "stages": [{ "id": "to_agent", "name": "寄給代送" }, "..."],
  "submissions": [{ "id": "s_…", "name": "2026-12 Value", "agent": "代送A", "service": "Value", "psaOrderNo": "", "note": "" }],
  "cards": [{
    "id": "c_…", "title": "Shohei Ohtani", "year": "2018", "set": "Topps Chrome", "cardNo": "#150",
    "limited": "23/99", "auto": true, "submissionId": "s_…", "declaredValue": "", "grade": "10", "certNo": "",
    "note": "", "dates": { "to_agent": "2026-09-02", "arrived": "2026-09-20" }
  }]
}
```
