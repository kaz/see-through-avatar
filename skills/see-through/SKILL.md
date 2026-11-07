---
name: see-through
description: See-through（shitagaki-lab/see-through）でキャラクター画像をレイヤーに分割する。GCP に GPU の VM（g2-standard-4、Spot が基本）を作って実行し、結果を work/NAME/seed-N/ に置き、VM を消す。新しいアバター用の分割や、シードを変えた分割のやり直しに使う。
---

# see-through

入力画像（バストアップの正面絵、口を閉じたもの）を See-through で複数のシードで分割し、`skills/create-avatar` が読める形（`work/NAME/seed-N/`、形式は `ARCHITECTURE.md`）にそろえる。GPU が要るので、GCP に VM を立てて実行し、終わったら必ず消す。

操作は `scripts/gcp.sh` にまとめてある。リポジトリの直下で、`PROJECT` と `ZONE` を付けて実行する。

```
PROJECT=<project> ZONE=<zone> skills/see-through/scripts/gcp.sh <command>
```

## 0. 始める前に（ユーザーに確認すること）

- **使う GCP プロジェクトとゾーン**。ゾーンは g2-standard-4（NVIDIA L4）が使えるところを選ぶ（`gcloud compute machine-types list --filter="name=g2-standard-4"` で確かめられる）。`gcloud config` に設定があればそれを使ってよいが、課金が発生するので、VM を作る前にプロジェクトとゾーンをユーザーに伝えて了承を得る。
- `gcloud auth list` でログイン済みか、Compute Engine API と IAP API が有効か。無効なら有効にしてよいかユーザーに聞く。
- GPU（L4）の割り当て（Spot 用）が足りているか。足りなければ作成時にエラーになる。
- SSH は IAP 経由で行う。プロジェクトに使えるネットワークがない、または IAP（35.235.240.0/20）からの SSH を許すファイアウォールがない場合は `network-create` で専用のものを作る（終わったら `network-delete` で消す）。

## 1. VM を作って準備する

```
gcp.sh create            # g2-standard-4、Spot。Spot が取れないときだけ --on-demand
gcp.sh setup             # See-through と依存関係、モデルを入れる（10〜15分。バックグラウンドで動く）
gcp.sh status            # 「SETUP_DONE」が出たら完了
```

- 組織ポリシーで Shielded VM と OS Login が必須のことが多いので、どちらも有効にして作る。
- `network-create` を使ったときは、先に `export NETWORK=seethrough-net SUBNET=seethrough-subnet` を設定してから `create` する。

## 2. 分割する

入力画像は `work/inputs/NAME.png` に置く（`work/` はリポジトリに入れない。生成 AI の画像は来歴情報を含むことがある）。

```
gcp.sh upload work/inputs/NAME.png
gcp.sh run 42,1,2,3      # 画像 × シードを順に実行。1つあたり約12分（モデルの読み込み約4分を含む）
gcp.sh status            # 進み具合。「ALL_DONE」で完了
```

- 新しい画像は、シードを4つ（42,1,2,3）で始める。シードによって、白目が出ない・目の周りに灰色の縁取りが出る・首が途切れる、といった差が出るため。
- 出力の名前（NAME）は画像のファイル名から拡張子を除いたもの。
- Spot の VM が途中で止められたら、`gcp.sh start` で起動し直し、同じ `run` をもう一度実行する（終わった分は飛ばす）。
- 待つあいだは、数分おきに `status` を見る程度でよい。

## 3. 結果を取り込む

```
gcp.sh fetch
```

結果をダウンロードして `work/_raw/日時/` に置き、シードごとに `work/NAME/seed-N/` へ書き出す（`scripts/export_layers.py`）。続けて、create-avatar の確認を実行する。

```
uv run skills/create-avatar/scripts/build_avatar.py check work/NAME/seed-*
```

全シードが NG（必須レイヤーの欠けなど）なら、VM を消す前に、別のシード（例：4,5,6,7）で `run` を追加する。

## 4. 片付ける（必ず行う）

```
gcp.sh delete            # VM とディスクを消す
gcp.sh network-delete    # network-create を使ったときだけ
gcloud compute instances list --project <project>   # 何も残っていないことを確かめる
```

分割結果を取り込んだら、エラーで途中終了した場合も含めて、VM を残さない。消したことをユーザーに伝える。

## 次の作業

`skills/create-avatar` でアバターを組み上げる。
