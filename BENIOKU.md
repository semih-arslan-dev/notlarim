# Notlarım

Kendi bilgisayarınızda çalışan not alma uygulaması. İnternet gerekmez, hiçbir veri dışarı gönderilmez.

## Kurulum
1. [Notlarim.exe dosyasını indirin](https://github.com/semih-arslan-dev/notlarim/releases/latest/download/Notlarim.exe) ve çift tıklayın. Python gerekmez.
   Kendini kurar, masaüstüne ve Başlat menüsüne **Notlarım** kısayolu koyar.
2. Windows "bilgisayarınızı korudu" derse (dosya imzasız olduğu için): "Ek bilgi", sonra "Yine de çalıştır".
3. Yeni sürüm gelince yeni exe'yi çift tıklamanız yeterli, notlar korunur.

Aynı bilgisayarda Python'la çalışan eski sürüm varsa notları kopyalanır; eski klasör olduğu gibi kalır.

- Pencereyi kapatınca uygulama arka planda çalışmaya devam eder (hatırlatıcılar için). Tamamen kapatmak için:
  ⚙️ → **Notlarım'ı tamamen kapat**.
- Bilgisayar açılınca hatırlatıcılar da çalışsın: ⚙️ → **Windows açılınca başlat**.
- Kaldırmak için: Windows Ayarlar → Uygulamalar → Notlarım. Notlarınız silinmez.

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
- Exe ile kurulduysa: `%LOCALAPPDATA%\Notlarim`
- `Notlarim.pyw` ile çalışıyorsa: bu klasördeki `data` klasörü

İçinde `notlar.db` (notlar), `images` (resimler), `dosyalar` (ekler) ve `yedekler` bulunur.

**Başka bilgisayara taşımak:** 💾 Yedekler → yeni yedek alın ve klasörünü açıp `yedek_...zip` dosyasını kopyalayın.
Yeni bilgisayarda 💾 Yedekler'den klasörü açıp dosyayı içine koyun, sonra listeden geri yükleyin.

## Geliştirme
- `app.py` sunucu ve notlar, `kurulum.py` exe'nin kurulumu, `static` arayüz.
- Python'la çalıştırma: `Notlarim.pyw`; kısayolu için `kisayol_olustur.ps1` (`-Baslangic` ile Windows açılışına da eklenir).
- Exe üretme: `build.bat` → `dist\Notlarim.exe` (PyInstaller gerekir). Önce `app.py` içindeki `VERSION` değerini artırın.
