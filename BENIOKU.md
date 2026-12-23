# Notlarım

Kendi bilgisayarınızda çalışan not alma uygulaması. İnternet gerekmez, hiçbir veri dışarı gönderilmez.

## Açma
- Masaüstündeki **Notlarım** kısayoluna çift tıklayın (Edge'de uygulama penceresi olarak açılır).
- Kısayol silinirse: bu klasörde `kisayol_olustur.ps1` dosyasına sağ tıklayıp **PowerShell ile çalıştır**ı seçin.
- Pencereyi kapatınca uygulama arka planda çalışmaya devam eder (hatırlatıcılar için). Tamamen kapatmak için:
  ⚙️ → **Notlarım'ı tamamen kapat**.

## Bilgisayar açılınca hatırlatıcılar da çalışsın
PowerShell'de bir kez şunu çalıştırın:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Users\LENOVO\Claude Code\Bilgisayarda dosya arama aracı\Notlarim\kisayol_olustur.ps1" -Baslangic
```

## Özellikler
- Klasörler (notu listeden klasöre sürükleyip bırakabilirsiniz), etiketler, sabitleme, favori, not rengi
- Türkçe uyumlu anında tam metin arama (“sukru” yazınca “Şükrü” bulunur)
- Açık notun içinde arama: notun üstündeki kutu veya Ctrl+F; bulunanlar renklenir, Enter ile sıradakine geçilir
- Bul ve değiştir: Ctrl+H
- İşlerim'e gönderme (⋯ menüsü): açık yapılacakları veya notu iş olarak, notu bilgi bankası kaydı olarak ekler
- Boş bırakılan notlar kendiliğinden çöp kutusuna gider; eskiler için ⚙️ → Boş notları temizle
- Zengin metin: başlıklar, kalın/italik, renk, vurgu, listeler, tablo, alıntı, kod, bağlantı
- Resim: Ctrl+V ile ekran görüntüsü yapıştırma, sürükle-bırak, boyutlandırma (resme tıklayın)
- Dosya eki: 📎 düğmesi, sürükle-bırak veya yapıştırma ile PDF, Word, Excel vb. (25 MB'a kadar); eke tıklayınca aç / klasöründe göster
- İçe aktarma: ⚙️ → Notları içe aktar (.txt, .md, .html dosyalarından not oluşturur)
- Yapılacaklar listesi; “Yapılacaklar” görünümünde açık işi olan notlar
- Hatırlatıcı: zamanı gelince Windows bildirimi
- Şablonlar: Servis Kaydı, Toplantı Notu, Günlük Plan, Sorun Çözüm Rehberi + kendi şablonlarınız
- Sürüm geçmişi, 30 günlük çöp kutusu, günlük otomatik yedek, yedekten geri yükleme
- Dışa aktarma: PDF (yazdır), Word (.doc), Markdown, HTML, tüm notlar .zip

## Veriler nerede?
Bu klasördeki `data` klasöründe: `notlar.db` (notlar), `images` (resimler), `dosyalar` (ekler), `yedekler`.
Klasörü başka yere taşırsanız kısayolu yeniden oluşturun.
