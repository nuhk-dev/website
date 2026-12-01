(function () {
  var FALLBACK_ERROR = 'Something went wrong. Please try again later.';

  function setupForm(form) {
    var endpoint = form.getAttribute('data-endpoint');
    if (!endpoint) return;

    var input = form.querySelector('input[name="email"]');
    var button = form.querySelector('button[type="submit"]');
    var error = null;

    function showError(message) {
      if (!error) {
        error = document.createElement('p');
        error.className = 'notify-error';
        error.setAttribute('role', 'alert');
        error.textContent = message;
        form.appendChild(error);
      } else {
        error.textContent = message;
      }
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();

      if (error) {
        error.remove();
        error = null;
      }

      button.disabled = true;

      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: input.value })
      })
        .then(function (response) {
          return response.json().catch(function () {
            return null;
          }).then(function (data) {
            return { response: response, data: data };
          });
        })
        .then(function (result) {
          if (result.response.ok && result.data && result.data.ok) {
            var done = document.createElement('p');
            done.className = 'notify-done';
            done.setAttribute('role', 'status');
            done.textContent = result.data.message;
            form.replaceWith(done);
            return;
          }

          var message = result.data && typeof result.data.message === 'string' && result.data.message
            ? result.data.message
            : FALLBACK_ERROR;
          showError(message);
          button.disabled = false;
        })
        .catch(function () {
          showError(FALLBACK_ERROR);
          button.disabled = false;
        });
    });
  }

  var forms = document.querySelectorAll('form[data-endpoint]');
  for (var i = 0; i < forms.length; i++) {
    setupForm(forms[i]);
  }
})();
